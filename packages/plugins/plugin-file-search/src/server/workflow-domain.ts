/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import type { Context } from '@nocobase/actions';
import { Op, type Model, Transaction } from '@nocobase/database';
import { EXECUTION_STATUS } from '@nocobase/plugin-workflow';
import type { WorkflowService } from './workflow';
import { DocumentIndexer } from './services/document-indexer';

export async function requestIndex(
  service: WorkflowService,
  documentId: string | number,
  action = 'index',
  retryId?: string | number,
) {
  const flow = await service.requireFlow();
  const db = service.app.db;
  const lock = await service.app.lockManager.tryAcquire('file-search:request:' + documentId, 10_000);
  return lock.runExclusive(async () => {
    const jobs = db.getRepository('fileSearchJobs');
    const existing = await jobs.findOne({ filter: { documentId, status: { $in: ['queued', 'running'] } } });
    if (existing && !retryId) return existing;
    if (existing && retryId && String(existing.id) !== String(retryId)) {
      throw Object.assign(new Error(service.t('Indexing is already in progress')), { status: 409 });
    }
    if (retryId) {
      const old = await jobs.findOne({ filterByTk: retryId });
      if (old?.get('workflowRunId')) await service.cancel(old.get('workflowRunId'));
    }
    return db.sequelize.transaction(
      { type: db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
      async (transaction) => {
        const runId = randomUUID();
        let job = retryId ? await jobs.findOne({ filterByTk: retryId, transaction, lock: true }) : null;
        const values = {
          documentId,
          action,
          status: 'queued',
          workflowRunId: runId,
          executionId: null,
          queuedAt: new Date(),
          startedAt: null,
          finishedAt: null,
          errorMessage: null,
          attempts: Number(job?.get('attempts') || 0),
        };
        if (job) await job.update(values, { transaction });
        else job = await jobs.create({ values, transaction });
        await service.enqueue(job.id, { documentId: String(documentId) }, runId, transaction, flow);
        return job;
      },
    );
  }, 60_000);
}

export async function executeStage(
  service: WorkflowService,
  _type: string,
  run: Model,
  _previous: unknown,
  signal: AbortSignal,
) {
  const job = await service.app.db.getRepository('fileSearchJobs').findOne({
    filter: { id: run.get('targetId'), workflowRunId: run.id, status: { $in: ['queued', 'running'] } },
  });
  if (!job) throw new Error(service.t('Workflow request was canceled or superseded'));
  signal.throwIfAborted();
  const [started] = await service.app.db.getCollection('fileSearchJobs').model.update(
    {
      status: 'running',
      startedAt: new Date(),
      workerId: service.app.name,
      attempts: Number(job.get('attempts') || 0) + 1,
      executionId: run.get('executionId'),
    },
    { where: { id: job.id, workflowRunId: run.id, status: { [Op.in]: ['queued', 'running'] } } },
  );
  if (!started) throw new Error(service.t('Workflow request was canceled or superseded'));
  const ctx = {
    app: service.app,
    db: service.app.db,
    log: service.app.logger,
    logger: service.app.logger,
    state: {},
    auth: {},
    get: () => '',
    request: { headers: {} },
    req: { headers: {} },
    throw(status: number, message: string) {
      throw Object.assign(new Error(message), { status });
    },
  } as unknown as Context;
  return new DocumentIndexer(service.app).indexDocument(ctx, run.get('input').documentId, signal);
}

export async function commitStage(
  service: WorkflowService,
  _type: string,
  run: Model,
  output: unknown,
  transaction: Transaction,
) {
  const result = output as Awaited<ReturnType<DocumentIndexer['indexDocument']>>;
  const jobs = service.app.db.getRepository('fileSearchJobs');
  const job = await jobs.findOne({
    filter: { id: run.get('targetId'), workflowRunId: run.id, status: 'running' },
    transaction,
    lock: true,
  });
  if (!job) return false;
  await service.app.db.getRepository('fileSearchDocuments').update({
    filterByTk: job.get('documentId'),
    values: result.documentValues,
    transaction,
  });
  await job.update({ status: 'succeeded', finishedAt: new Date(), errorMessage: null }, { transaction });
  return true;
}

export async function syncTerminal(
  service: WorkflowService,
  run: Model,
  status: number,
  output: unknown,
  transaction: Transaction,
) {
  const canceled = status === EXECUTION_STATUS.CANCELED || status === EXECUTION_STATUS.ABORTED;
  const error =
    status === EXECUTION_STATUS.RESOLVED
      ? service.t('Workflow completed without finishing the plugin request')
      : output && typeof output === 'object' && 'error' in output
        ? String(output.error)
        : service.t('Workflow execution failed or was canceled');
  const [updated] = await service.app.db.getCollection('fileSearchJobs').model.update(
    { status: canceled ? 'cancelled' : 'failed', errorMessage: error, finishedAt: new Date() },
    {
      where: { id: run.get('targetId'), workflowRunId: run.id, status: { [Op.in]: ['queued', 'running'] } },
      transaction,
    },
  );
  if (updated && !canceled) {
    await service.app.db.getRepository('fileSearchDocuments').update({
      filterByTk: run.get('input').documentId,
      values: { status: 'failed', errorMessage: error },
      transaction,
    });
  }
}

export async function recoverLegacy(service: WorkflowService) {
  // Upgrade only unbound jobs. Existing workflow attempts keep their original execution and history.
  const jobs = await service.app.db.getRepository('fileSearchJobs').find({
    filter: { workflowRunId: null, status: { $in: ['queued', 'running'] } },
  });
  for (const job of jobs) {
    const lock = await service.app.lockManager.tryAcquire('file-search:request:' + job.get('documentId'), 10_000);
    await lock.runExclusive(async () => {
      await job.reload();
      if (job.get('workflowRunId') || !['queued', 'running'].includes(job.get('status'))) return;
      const flow = await service.requireFlow();
      await service.app.db.sequelize.transaction(
        { type: service.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
        async (transaction) => {
          const runId = randomUUID();
          await job.update({ workflowRunId: runId, status: 'queued', startedAt: null }, { transaction });
          await service.enqueue(job.id, { documentId: String(job.get('documentId')) }, runId, transaction, flow);
        },
      );
    }, 60_000);
  }
}
