/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import KnowledgeBasePlugin from '../../../../plugin-knowledge-base/src/server/plugin';
import { RUNS, VectorizationBusy } from '../../../../plugin-knowledge-base/src/server/services/vectorization-workflow';
import { createStoredKnowledgeBaseDocument } from '../../../../plugin-knowledge-base/src/server/utils/create-document';
import WorkflowKnowledgeBasePlugin from '../plugin';
import { assertSafeWorkflow } from '../provision';

let app: MockServer;
let domain: KnowledgeBasePlugin;
let adapter: WorkflowKnowledgeBasePlugin;
let kbId: string;
let root: ReturnType<MockServer['agent']>;
const embedding = vi.fn(async (chunks: Array<{ pageContent: string }>) => chunks.map(() => [1, 0, 0]));
const upsert = vi.fn(async () => {});
async function waitFor<T>(load: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const result = await load();
    if (ready(result)) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${JSON.stringify(await load())}`);
}
async function create(text = 'PRIVATE_SOURCE_TEXT '.repeat(150)) {
  return createStoredKnowledgeBaseDocument(app.db, {
    knowledgeBaseId: kbId,
    filename: 'fixture.txt',
    textContent: text,
    status: 'pending',
  });
}
async function runFor(documentId: string) {
  return app.db.getRepository(RUNS).findOne({ filter: { documentId }, sort: ['-createdAt'] });
}
async function finish(documentId: string) {
  return waitFor(
    async () => {
      await adapter.tick();
      return runFor(documentId);
    },
    (run) => Boolean(run && !run.activeKey),
  );
}
beforeAll(async () => {
  vi.stubEnv('KB_DEFAULT_VECTOR_DATABASE_PROVIDER', '');
  app = await getApp({
    acl: true,
    skipSupervisor: true,
    plugins: [
      'ai',
      'workflow-loop',
      [KnowledgeBasePlugin, { name: 'plugin-knowledge-base', packageName: 'plugin-knowledge-base' }],
      [WorkflowKnowledgeBasePlugin, { name: 'plugin-workflow-knowledge-base' }],
    ],
  });
  domain = app.pm.get('plugin-knowledge-base');
  adapter = app.pm.get('plugin-workflow-knowledge-base');
  vi.spyOn(domain.indexLifecycle, 'sweep').mockResolvedValue(undefined);
  vi.spyOn(domain.vectorizationPipeline, 'embed').mockImplementation(embedding);
  vi.spyOn(domain.vectorizationPipeline, 'upsert').mockImplementation(upsert);
  const user = await app.db.getRepository('users').findOne();
  if (!user) throw new Error('Root user missing');
  root = await app.agent().loginUsingId(user.id);
  const setup = await root.resource('workflowKnowledgeBase').setup();
  expect(setup.status).toBe(200);
  expect(setup.body.data.enabled).toBe(true);
  const database = await app.db.getRepository('aiVectorDatabases').create({
    values: {
      name: 'Workflow test',
      provider: 'qdrant',
      connectParams: { url: 'http://127.0.0.1:1', collectionName: 'test', apiKey: 'PRIVATE_PROVIDER_SECRET' },
    },
  });
  const store = await app.db
    .getRepository('aiVectorStores')
    .create({ values: { name: 'Test', vectorDatabaseId: database.id, llmService: 'test', embeddingModel: 'test' } });
  const kb = await app.db
    .getRepository('aiKnowledgeBases')
    .create({ values: { name: 'Workflow fixture', type: 'LOCAL', vectorStoreId: store.id, accessLevel: 'PUBLIC' } });
  kbId = String(kb.id);
}, 120000);
afterAll(async () => {
  await app?.destroy();
  vi.unstubAllEnvs();
});

it('creates one transactional outbox request and runs the native graph without private data in jobs', async () => {
  const document = await create('PRIVATE_SOURCE_TEXT '.repeat(2500));
  const run = await runFor(String(document.id));
  expect(run?.activeKey).toBe(String(document.id));
  await Promise.all([
    domain.vectorizationWorkflow.request(String(document.id)),
    domain.vectorizationWorkflow.request(String(document.id)),
  ]);
  expect(await app.db.getRepository(RUNS).count({ filter: { documentId: document.id } })).toBe(1);
  const completed = await finish(String(document.id));
  expect(completed.status).toBe('succeeded');
  expect(completed.chunkCount).toBeGreaterThan(32);
  expect(completed.completedBatches).toBeGreaterThan(1);
  expect(completed.artifact).toEqual({});
  await document.reload();
  expect(document.status).toBe('success');
  expect(document.activeIndexRevision).toBe(completed.revision);
  const execution = await app.db.getRepository('executions').findOne({ filterByTk: completed.executionId });
  const jobs = await app.db.getRepository('jobs').find({ filter: { executionId: execution?.id } });
  const serialized = JSON.stringify([execution, jobs]);
  expect(serialized).not.toContain('PRIVATE_SOURCE_TEXT');
  expect(serialized).not.toContain('PRIVATE_PROVIDER_SECRET');
  expect(jobs.map((job) => job.nodeKey)).toContain('kb_batches');
  const progress = await root.resource('aiKnowledgeBaseDoc').vectorization({ filterByTk: document.id });
  expect(progress.status).toBe(200);
  expect(progress.body.data.run.status).toBe('succeeded');
  expect(JSON.stringify(progress.body)).not.toContain('checkpoints');
}, 60000);

it('rolls back the document and its outbox together', async () => {
  const before = await app.db.getRepository(RUNS).count();
  await expect(
    app.db.sequelize.transaction(async (transaction) => {
      await app.db
        .getRepository('aiKnowledgeBaseDocuments')
        .create({ values: { knowledgeBaseId: kbId, status: 'pending', textContent: 'rollback' }, transaction });
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  expect(await app.db.getRepository(RUNS).count()).toBe(before);
});

it('replays a failed write from its embedding checkpoint', async () => {
  embedding.mockClear();
  upsert.mockClear();
  upsert.mockRejectedValueOnce(new Error('ambiguous write'));
  const document = await create('Retry batch');
  await adapter.tick();
  const queued = await waitFor(
    async () => {
      await adapter.tick();
      return runFor(String(document.id));
    },
    (run) => run?.status === 'queued' && Boolean(run.errorCode),
  );
  expect(queued.attempt).toBe(1);
  expect(embedding).toHaveBeenCalledTimes(1);
  await queued.update({ nextRetryAt: null });
  const completed = await finish(String(document.id));
  expect(completed.status).toBe('succeeded');
  expect(completed.attempt).toBe(2);
  expect(embedding).toHaveBeenCalledTimes(1);
  expect(upsert).toHaveBeenCalledTimes(2);
}, 60000);

it('cancels in-flight work and prevents activation after a late embedding response', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  embedding.mockImplementationOnce(async (chunks) => {
    await gate;
    return chunks.map(() => [1, 0, 0]);
  });
  const document = await create('Cancel fixture');
  await adapter.tick();
  const run = await waitFor(
    () => runFor(String(document.id)),
    (run) => run?.stage === 'batch',
  );
  try {
    await expect(
      domain.vectorizationWorkflow.execute(String(run.id), String(run.executionId), 'batch', 0),
    ).rejects.toBeInstanceOf(VectorizationBusy);
    const response = await root.resource('aiKnowledgeBaseDoc').cancelVectorization({ filterByTk: document.id });
    expect(response.status).toBe(200);
    await adapter.tick();
    const execution = await app.db.getRepository('executions').findOne({ filterByTk: run.executionId });
    expect(execution?.status).toBeLessThan(0);
  } finally {
    release();
  }
  await waitFor(
    async () => {
      await document.reload();
      return document;
    },
    (doc) => doc.status === 'failed',
  );
  expect(document.activeIndexRevision).toBeNull();
  expect((await domain.vectorizationWorkflow.get(String(run.id))).status).toBe('cancelled');
});

it('blocks raw artifacts and managed graph mutation even for root', async () => {
  expect((await root.resource(RUNS).list()).status).toBe(404);
  expect((await root.resource('aiKnowledgeBaseVectorizationRequests').list()).status).toBe(404);
  const flow = await adapter.activeRevision();
  if (!flow) throw new Error('Workflow missing');
  expect(await assertSafeWorkflow(app, flow.id)).toBe(true);
  expect((await root.resource('workflows').update({ filterByTk: flow.id, values: { enabled: false } })).status).toBe(
    403,
  );
});

it('drains reconciliation on stop', async () => {
  const internal = adapter as unknown as { stop(): Promise<void>; timer?: NodeJS.Timeout; start(): Promise<void> };
  await internal.stop();
  expect(internal.timer).toBeUndefined();
  await internal.start();
});

it('activates an empty revision without calling embeddings', async () => {
  embedding.mockClear();
  const document = await create('   ');
  const completed = await finish(String(document.id));
  expect(completed.status).toBe('succeeded');
  expect(completed.chunkCount).toBe(0);
  expect(embedding).not.toHaveBeenCalled();
}, 60000);

it('keeps the active index when a reprocess is superseded during embedding', async () => {
  const document = await create('Original version');
  const original = await finish(String(document.id));
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  embedding.mockImplementationOnce(async (chunks) => {
    await gate;
    return chunks.map(() => [1, 0, 0]);
  });
  await domain.indexLifecycle.requestReprocess(String(document.id), { textContent: 'Second version' });
  await adapter.tick();
  const previous = await waitFor(
    () => runFor(String(document.id)),
    (run) => run?.stage === 'batch' && run.id !== original.id,
  );
  try {
    await document.reload();
    expect(document.activeIndexRevision).toBe(original.revision);
    await domain.indexLifecycle.requestReprocess(String(document.id), { textContent: 'Third version' });
    expect((await domain.vectorizationWorkflow.get(String(previous.id))).status).toBe('cancelled');
  } finally {
    release();
  }
  const latest = await finish(String(document.id));
  expect(latest.status).toBe('succeeded');
  await document.reload();
  expect(document.activeIndexRevision).toBe(latest.revision);
  expect(document.activeIndexRevision).not.toBe(previous.revision);
}, 60000);

it('denies progress and execution reads for an inaccessible knowledge base', async () => {
  const owner = await app.db
    .getRepository('users')
    .create({ values: { username: 'kb-workflow-private-owner', roles: ['member'] } });
  const stranger = await app.db
    .getRepository('users')
    .create({ values: { username: 'kb-workflow-stranger', roles: ['member'] } });
  const kb = await app.db.getRepository('aiKnowledgeBases').findOne({ filterByTk: kbId });
  const privateKb = await app.db.getRepository('aiKnowledgeBases').create({
    values: {
      name: 'Private workflow KB',
      type: 'LOCAL',
      accessLevel: 'BASIC',
      ownerId: owner.id,
      vectorStoreId: kb?.vectorStoreId,
    },
  });
  const document = await createStoredKnowledgeBaseDocument(app.db, {
    knowledgeBaseId: privateKb.id,
    textContent: 'private',
    status: 'pending',
  });
  const completed = await finish(String(document.id));
  const strangerAgent = await app.agent().login(stranger, 'member');
  expect((await strangerAgent.resource('aiKnowledgeBaseDoc').vectorization({ filterByTk: document.id })).status).toBe(
    404,
  );
  expect(
    (await strangerAgent.resource('aiKnowledgeBaseDoc').cancelVectorization({ filterByTk: document.id })).status,
  ).toBe(403);
  // Even when a role can read native workflow history, the KB boundary still filters this execution.
  app.acl.getRole('member').grantAction('executions:get');
  const read = await strangerAgent.resource('executions').get({ filterByTk: completed.executionId });
  expect([403, 404], JSON.stringify(read.body)).toContain(read.status);
}, 60000);

it('retries post-activation failure without embedding again', async () => {
  embedding.mockClear();
  const effect = vi
    .spyOn(domain.vectorizationPipeline, 'finalize')
    .mockRejectedValueOnce(new Error('post-activation unavailable'));
  try {
    const document = await create('Post activation');
    await adapter.tick();
    const queued = await waitFor(
      async () => {
        await adapter.tick();
        return runFor(String(document.id));
      },
      (run) => run?.status === 'queued' && Boolean(run.errorCode),
    );
    await document.reload();
    expect(document.status).toBe('success');
    expect(document.activeIndexRevision).toBe(queued.revision);
    await queued.update({ nextRetryAt: null });
    expect((await finish(String(document.id))).status).toBe('succeeded');
    expect(embedding).toHaveBeenCalledTimes(1);
  } finally {
    effect.mockRestore();
  }
}, 60000);

it('starts while another node owns the reconciliation lease', async () => {
  const internal = adapter as unknown as { stop(): Promise<void>; start(): Promise<void> };
  await internal.stop();
  const lock = await app.lockManager.tryAcquire('kb-vectorization:reconcile');
  const release = await lock.acquire(30_000);
  try {
    await expect(internal.start()).resolves.toBeUndefined();
    await expect(adapter.activeRevision()).resolves.toBeTruthy();
  } finally {
    await release();
  }
  await adapter.tick();
}, 60000);

it('drains an active stage and recovers its pending native job after restart', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  embedding.mockImplementationOnce(async (chunks) => {
    await gate;
    return chunks.map(() => [1, 0, 0]);
  });
  const document = await create('Restart checkpoint');
  await adapter.tick();
  await waitFor(
    () => runFor(String(document.id)),
    (run) => run?.stage === 'batch',
  );
  const internal = adapter as unknown as { stop(): Promise<void>; start(): Promise<void> };
  let stopped = false;
  const stopping = internal.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(stopped).toBe(false);
  release();
  await stopping;
  await internal.start();
  expect((await finish(String(document.id))).status).toBe('succeeded');
}, 60000);
