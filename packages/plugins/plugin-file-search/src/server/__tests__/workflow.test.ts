/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import type { WorkflowModel } from '@nocobase/plugin-workflow';
import Plugin from '../plugin';
import { DocumentIndexer } from '../services/document-indexer';
import { requestIndex, recoverLegacy } from '../workflow-domain';
import { WorkflowService } from '../workflow';
import { RUNS_COLLECTION, WORKFLOW_KEY } from '../../shared/workflow';

let app: MockServer;
let plugin: Plugin;
const output = {
  doc_id: 'indexed-document',
  documentValues: {
    filename: 'test.txt',
    mimetype: 'text/plain',
    extname: '.txt',
    size: 10,
    checksum: 'test',
    status: 'indexed',
    pageIndexDocId: 'indexed-document',
    indexedAt: new Date(),
    errorMessage: null,
  },
};
const index = vi.spyOn(DocumentIndexer.prototype, 'indexDocument');

beforeAll(async () => {
  app = await getApp({ plugins: [], skipSupervisor: true });
  await app.pm.add(Plugin, { name: 'plugin-file-search', enabled: true });
  plugin = app.pm.get('plugin-file-search');
  await plugin.beforeLoad();
  await app.db.sync();
  await plugin.load();
  await plugin.workflowService.start();
});
beforeEach(() => {
  index.mockReset().mockResolvedValue(output);
});
afterAll(async () => {
  await plugin?.workflowService.stop();
  await app?.destroy();
  index.mockRestore();
});

async function document() {
  return app.db
    .getRepository('fileSearchDocuments')
    .create({ values: { filename: 'test.txt', fileId: randomUUID(), fileCollection: 'attachments' } });
}
async function flow() {
  return app.db
    .getRepository('workflows')
    .findOne({ filter: { key: WORKFLOW_KEY, current: true } }) as Promise<WorkflowModel>;
}
async function completed(jobId: string | number) {
  await vi.waitFor(
    async () => {
      const job = await app.db.getRepository('fileSearchJobs').findOne({ filterByTk: jobId });
      expect(job.status).toBe('succeeded');
      const run = await app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: job.workflowRunId });
      const execution = await app.db.getRepository('executions').findOne({ filterByTk: run.executionId });
      expect(execution.status).toBe(1);
    },
    { timeout: 15_000 },
  );
}

it('uses the native collection trigger, persists the pending job, and commits indexing output', async () => {
  index.mockImplementationOnce(async () => {
    expect(await app.db.getRepository('jobs').count({ filter: { status: 0 } })).toBeGreaterThan(0);
    return output;
  });
  const doc = await document();
  const job = await requestIndex(plugin.workflowService, doc.id);
  await completed(job.id);
  await doc.reload();
  expect(doc.pageIndexDocId).toBe(output.doc_id);
  expect(index).toHaveBeenCalledTimes(1);
  expect((await flow()).type).toBe('collection');
});

it('deduplicates admission and preserves an administrator-disabled workflow', async () => {
  const workflow = await flow();
  const trigger = plugin.workflowService.workflow.triggers.get('collection');
  trigger.off(workflow);
  const doc = await document();
  const first = await requestIndex(plugin.workflowService, doc.id);
  const second = await requestIndex(plugin.workflowService, doc.id);
  expect(second.id).toBe(first.id);
  expect(await app.db.getRepository(RUNS_COLLECTION).count({ filter: { targetId: String(first.id) } })).toBe(1);
  await plugin.workflowService.cancel(first.workflowRunId);
  await workflow.update({ enabled: false });
  await expect(requestIndex(plugin.workflowService, (await document()).id)).rejects.toThrow('disabled');
  await plugin.workflowService.provision();
  await workflow.reload();
  expect(workflow.enabled).toBe(false);
  await workflow.update({ enabled: true });
});

it('recovers a lost collection dispatch from its outbox', async () => {
  const workflow = await flow();
  const trigger = plugin.workflowService.workflow.triggers.get('collection');
  trigger.off(workflow);
  const job = await requestIndex(plugin.workflowService, (await document()).id);
  await app.db
    .getCollection(RUNS_COLLECTION)
    .model.update({ createdAt: new Date(Date.now() - 120_000) }, { where: { id: job.workflowRunId }, silent: true });
  const old = await app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: job.workflowRunId });
  expect(Date.now() - new Date(old.createdAt).getTime()).toBeGreaterThan(60_000);
  trigger.on(workflow);
  await plugin.workflowService.reconcile();
  await completed(job.id);
  expect(index).toHaveBeenCalledTimes(1);
});

it('recovers pending work and a lost resume without repeating completed indexing', async () => {
  const service = plugin.workflowService;
  const launch = vi.spyOn(service, 'launch').mockImplementation(() => {});
  const job = await requestIndex(service, (await document()).id);
  await vi.waitFor(
    async () => {
      const run = await app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: job.workflowRunId });
      expect(await app.db.getRepository('jobs').count({ filter: { executionId: run.executionId, status: 0 } })).toBe(1);
    },
    { timeout: 15_000 },
  );
  launch.mockRestore();
  const resume = vi.spyOn(service.workflow, 'resume').mockResolvedValueOnce(undefined);
  await service.reconcile();
  await vi.waitFor(() => expect(resume).toHaveBeenCalled(), { timeout: 10_000 });
  resume.mockRestore();
  await service.reconcile();
  await completed(job.id);
  expect(index).toHaveBeenCalledTimes(1);
});

it('keeps late results fenced after cancellation and gives retry a new execution', async () => {
  let finish!: (value: typeof output) => void;
  index.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const doc = await document();
  const job = await requestIndex(plugin.workflowService, doc.id);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 10_000 });
  const oldRunId = job.workflowRunId;
  await plugin.workflowService.cancel(oldRunId);
  finish(output);
  await vi.waitFor(() => expect(plugin.workflowService.status().processing).toBe(false));
  await job.reload();
  await doc.reload();
  expect(job.status).toBe('cancelled');
  expect(doc.pageIndexDocId).toBeFalsy();
  const retried = await requestIndex(plugin.workflowService, doc.id, 'index', job.id);
  expect(retried.workflowRunId).not.toBe(oldRunId);
  await completed(job.id);
  expect(await app.db.getRepository(RUNS_COLLECTION).count({ filter: { targetId: String(job.id) } })).toBe(2);
});

async function holdPendingJob() {
  const launch = vi.spyOn(plugin.workflowService, 'launch').mockImplementation(() => {});
  try {
    const job = await requestIndex(plugin.workflowService, (await document()).id);
    let pending;
    await vi.waitFor(
      async () => {
        const run = await app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: job.workflowRunId });
        pending = await app.db.getRepository('jobs').findOne({ filter: { executionId: run.executionId, status: 0 } });
        expect(pending).toBeTruthy();
      },
      { timeout: 10_000 },
    );
    return { job, pending };
  } finally {
    launch.mockRestore();
  }
}

it('allows only one worker to claim a pending native job', async () => {
  const { job, pending } = await holdPendingJob();
  const other = new WorkflowService(app);
  other.workflow = plugin.workflowService.workflow;
  await Promise.all([plugin.workflowService.process(pending.id), other.process(pending.id)]);
  await completed(job.id);
  expect(index).toHaveBeenCalledTimes(1);
});

it('reclaims an expired lease and rejects the previous worker result', async () => {
  const { job, pending } = await holdPendingJob();
  let finish!: (value: typeof output) => void;
  index.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const stale = plugin.workflowService.process(pending.id);
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  await app.db
    .getCollection(RUNS_COLLECTION)
    .model.update({ leaseUntil: new Date(Date.now() - 1000) }, { where: { id: job.workflowRunId } });
  const other = new WorkflowService(app);
  other.workflow = plugin.workflowService.workflow;
  await other.process(pending.id);
  await completed(job.id);
  finish({ ...output, documentValues: { ...output.documentValues, pageIndexDocId: 'stale' } });
  await stale;
  const doc = await app.db.getRepository('fileSearchDocuments').findOne({ filterByTk: job.documentId });
  expect(doc.pageIndexDocId).toBe(output.doc_id);
  expect(index).toHaveBeenCalledTimes(2);
});

it('adopts legacy queued work once and records a failed instruction in native history', async () => {
  const doc = await document();
  const job = await app.db
    .getRepository('fileSearchJobs')
    .create({ values: { documentId: doc.id, status: 'queued', action: 'index' } });
  index.mockRejectedValueOnce(new Error('Index provider unavailable'));
  await recoverLegacy(plugin.workflowService);
  await vi.waitFor(
    async () => {
      await job.reload();
      expect(job.status).toBe('failed');
      expect(job.errorMessage).toBe('Index provider unavailable');
    },
    { timeout: 10_000 },
  );
  await recoverLegacy(plugin.workflowService);
  await doc.reload();
  expect(doc.status).toBe('failed');
  const runs = await app.db.getRepository(RUNS_COLLECTION).find({ filter: { targetId: String(job.id) } });
  expect(runs).toHaveLength(1);
  await vi.waitFor(async () => {
    const execution = await app.db.getRepository('executions').findOne({ filterByTk: runs[0].executionId });
    expect(execution.status).toBeLessThan(0);
  });
  expect(index).toHaveBeenCalledTimes(1);
});
