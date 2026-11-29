/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  type Processor,
  type FlowNodeModel,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type { AttachmentModel, PluginFileManagerServer } from '@nocobase/plugin-file-manager';
import { TesseractRunner } from 'plugin-file-preview-auth';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createWriteStream } from 'fs';
import fs from 'fs/promises';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import path from 'path';
import os from 'os';

const KEY = 'file-ocr';
const NS = 'plugin-workflow-file-ocr';
const TIMEOUT = 15 * 60_000;
const exec = promisify(execFile);
type ID = string | number;

export function sourceVersion(file: { get(key: string): unknown }): string {
  return JSON.stringify(['storageId', 'path', 'filename', 'size', 'updatedAt'].map((key) => file.get(key)));
}

export function byteLimit(max = 200 * 1024 * 1024) {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > max ? new Error('OCR input exceeds the size limit') : null, chunk);
    },
  });
}

class FileOcrInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly owner: FileOcrPlugin,
  ) {
    super(workflow);
  }
  async run(_node: FlowNodeModel, _input: unknown, processor: Processor, options?: { signal?: AbortSignal }) {
    const context = processor.execution.context as { data?: { id?: ID } };
    const id = context?.data?.id;
    if (id == null) return { status: JOB_STATUS.ERROR };
    const job = processor.saveJob({ status: JOB_STATUS.PENDING, nodeId: _node.id, nodeKey: _node.key });
    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }
    const finish = async () => {
      try {
        await this.owner.process(
          id,
          processor.execution.id,
          processor.execution.workflowId,
          abort.signal,
          async (error) => {
            if (error) processor.logger.error('OCR request failed', { requestId: id, error });
            const execution = await this.workflow.db
              .getRepository('executions')
              .findOne({ filterByTk: processor.execution.id });
            if (execution?.status !== 0) return;
            await this.workflow.db.getRepository('jobs').update({
              filter: { id: job.id, status: JOB_STATUS.PENDING },
              values: {
                status: error ? JOB_STATUS.ERROR : JOB_STATUS.RESOLVED,
                result: { requestId: id },
              },
            });
            const saved = await this.workflow.db.getRepository('jobs').findOne({ filterByTk: job.id });
            if (saved && !this.owner.isStopping()) await this.workflow.resume(saved);
          },
        );
      } finally {
        abort.dispose();
      }
    };
    finish().catch((error) => {
      processor.logger.error('OCR completion could not be recorded', { error });
    });
  }
  async resume(_node: FlowNodeModel, job: { status: number; result?: unknown }) {
    return job;
  }
}

export default class FileOcrPlugin extends Plugin {
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private active = new Map<AbortController, Promise<void>>();
  private stopping = false;
  private cursor?: ID;
  isStopping() {
    return this.stopping;
  }
  private workflow!: WorkflowPlugin;

  async beforeLoad() {
    await this.db.import({ directory: path.join(__dirname, 'collections') });
  }
  async load() {
    this.workflow = this.app.pm.get('workflow');
    this.workflow.registerInstruction(KEY, new FileOcrInstruction(this.workflow, this));
    this.app.resourceManager.define({
      name: 'workflowFileOcr',
      actions: {
        recoverLegacy: async (ctx, next) => {
          if (!ctx.state.currentRoles?.includes('root')) ctx.throw(403);
          const rows = await this.db
            .getRepository('attachmentOcrResults')
            .find({ filter: { status: 'pending-ocr' }, limit: 100 });
          for (const row of rows) await this.request(row.attachmentId);
          ctx.body = { count: rows.length };
          await next();
        },
      },
    });
    this.app.acl.allow('workflowFileOcr', 'recoverLegacy', 'loggedIn');
    this.app.on('afterStart', this.start);
    this.app.prependListener('beforeStop', this.stop);
    this.app.on('beforeDestroy', this.destroy);
  }
  private start = async () => {
    this.stopping = false;
    await this.provision();
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error) => {
              this.log.error('OCR reconciliation failed', { error });
            })
            .finally(() => {
              this.reconciling = undefined;
            });
        }
      }, 30_000);
      this.timer.unref();
    }
  };
  private stop = async () => {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.active.keys()) controller.abort();
    await Promise.allSettled([...this.active.values()]);
    await this.reconciling;
  };
  private destroy = async () => {
    this.app.off('afterStart', this.start);
    this.app.off('beforeStop', this.stop);
    this.app.off('beforeDestroy', this.destroy);
    await this.stop();
  };
  async beforeDisable() {
    await this.destroy();
  }

  private async provision() {
    const lock = await this.app.lockManager.tryAcquire('file-ocr:provision', 30_000);
    await lock.runExclusive(async () => {
      const repo = this.db.getRepository('workflows');
      if (await repo.findOne({ filter: { key: KEY } })) return;
      await this.db.sequelize.transaction(async (transaction) => {
        const flow = (await repo.create({
          values: {
            key: KEY,
            title: String(this.t('File OCR')),
            type: 'collection',
            sync: false,
            enabled: false,
            config: { collection: 'fileOcrRequests', mode: 1, condition: { workflowKey: { $eq: KEY } } },
            options: { timeout: TIMEOUT },
          },
          transaction,
        })) as WorkflowModel;
        await flow.createNode({ type: KEY, title: String(this.t('File OCR')), config: {} }, { transaction });
        await flow.update({ enabled: true }, { transaction });
      });
    }, 60_000);
  }

  // Called only after the preview endpoint has checked attachment authorization.
  async request(attachmentId: ID) {
    if (this.stopping) throw new Error(String(this.t('OCR is unavailable. Check worker dependencies.')));
    const flow = await this.db.getRepository('workflows').findOne({ filter: { key: KEY, enabled: true } });
    if (!flow) throw new Error(String(this.t('OCR is unavailable. Check worker dependencies.')));
    await this.db.sequelize.transaction(async (transaction) => {
      const file = await this.db
        .getRepository('attachments')
        .findOne({ filterByTk: attachmentId, transaction, lock: transaction.LOCK.UPDATE });
      if (!file) throw new Error('Attachment not found');
      const requests = this.db.getRepository('fileOcrRequests');
      if (await requests.findOne({ filter: { attachmentId, state: { $in: ['queued', 'running'] } }, transaction }))
        return;
      const results = this.db.getRepository('attachmentOcrResults');
      const previous = await results.findOne({ filter: { attachmentId }, transaction });
      const values = { attachmentId, status: 'pending-ocr', error: null };
      if (previous) await previous.update(values, { transaction });
      else await results.create({ values, transaction });
      await requests.create({
        values: {
          attachmentId,
          workflowId: flow.id,
          workflowKey: flow.key,
          source: sourceVersion(file),
          state: 'queued',
        },
        transaction,
      });
    });
  }

  async process(
    id: ID,
    executionId: ID,
    workflowId: ID,
    signal?: AbortSignal,
    complete?: (error?: unknown) => Promise<void>,
  ) {
    if (this.stopping) throw new Error('OCR worker is stopping');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, TIMEOUT);
    const work = this.run(id, executionId, workflowId, controller.signal).then(
      () => complete?.(),
      (error: unknown) => {
        if (complete) return complete(error);
        throw error;
      },
    );
    this.active.set(controller, work);
    try {
      await work;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      this.active.delete(controller);
    }
  }

  private async run(id: ID, executionId: ID, workflowId: ID, signal: AbortSignal) {
    const requests = this.db.getRepository('fileOcrRequests');
    const claimed = await this.db.sequelize.transaction(async (transaction) => {
      const request = await requests.findOne({ filterByTk: id, transaction, lock: transaction.LOCK.UPDATE });
      if (!request || String(request.workflowId) !== String(workflowId) || request.state !== 'queued') return null;
      await request.update({ state: 'running', executionId }, { transaction });
      return request;
    });
    if (!claimed) throw new Error('OCR request is already owned or not bound to this workflow');
    let directory: string | undefined;
    let release: (() => void | Promise<void>) | undefined;
    try {
      // One OCR process per application across cluster nodes. Waiting is bounded by the execution deadline.
      while (!release) {
        signal.throwIfAborted();
        try {
          const lock = await this.app.lockManager.tryAcquire('file-ocr:capacity', 0);
          release = await lock.acquire(TIMEOUT + 60_000);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      signal.throwIfAborted();
      await this.checkDependencies(signal);
      const file = await this.db.getRepository('attachments').findOne({ filterByTk: claimed.attachmentId });
      if (!file || sourceVersion(file) !== claimed.source) throw new Error('OCR source changed');
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-file-ocr-'));
      const target = path.join(
        directory,
        String(file.filename).toLowerCase().endsWith('.pdf') ? 'input.pdf' : 'input.image',
      );
      const manager = this.app.pm.get<PluginFileManagerServer>('file-manager');
      const { stream } = await openStream(manager, file as AttachmentModel, signal);
      await pipeline(stream, byteLimit(), createWriteStream(target), { signal });
      const result = await new TesseractRunner().runOcr(target, claimed.attachmentId, signal);
      signal.throwIfAborted();
      if (!(await this.settle(id, executionId, result))) throw new Error('OCR source or execution changed');
    } catch (error) {
      await this.settle(id, executionId, null);
      throw error;
    } finally {
      try {
        if (directory) await fs.rm(directory, { recursive: true, force: true });
      } finally {
        await release?.();
      }
    }
  }

  async checkDependencies(signal: AbortSignal) {
    const { stdout } = await exec('tesseract', ['--list-langs'], { signal, timeout: 10_000 });
    if (!['eng', 'vie'].every((lang) => stdout.split(/\s+/).includes(lang)))
      throw new Error('OCR language data eng/vie is missing');
    await exec('pdftoppm', ['-v'], { signal, timeout: 10_000 });
  }

  private async settle(id: ID, executionId: ID, result: unknown) {
    return this.db.sequelize.transaction(async (transaction) => {
      const request = await this.db
        .getRepository('fileOcrRequests')
        .findOne({ filterByTk: id, transaction, lock: transaction.LOCK.UPDATE });
      if (!request || request.state !== 'running' || String(request.executionId) !== String(executionId)) return;
      const file = await this.db
        .getRepository('attachments')
        .findOne({ filterByTk: request.attachmentId, transaction, lock: transaction.LOCK.UPDATE });
      const execution = result
        ? await this.db.getRepository('executions').findOne({ filterByTk: executionId, transaction })
        : null;
      const valid = Boolean(result && execution?.status === 0 && file && sourceVersion(file) === request.source);
      await request.update({ state: valid ? 'completed' : 'failed' }, { transaction });
      if (file)
        await this.db.getRepository('attachmentOcrResults').update({
          filter: { attachmentId: request.attachmentId },
          values: {
            status: valid ? 'waiting-verify' : 'failed',
            data: valid ? result : null,
            error: valid
              ? null
              : this.app.i18n.t('OCR processing failed. Check the server logs and retry.', { ns: NS }),
          },
          transaction,
        });
      return valid;
    });
  }

  private async reconcile() {
    if (this.stopping || !this.workflow.serving()) return;
    const requests = await this.db
      .getRepository('fileOcrRequests')
      .find({ filter: this.cursor == null ? {} : { id: { $gt: this.cursor } }, sort: ['id'], limit: 100 });
    this.cursor = requests.length === 100 ? requests[requests.length - 1].id : undefined;
    for (const request of requests) {
      if (this.stopping) return;
      if (request.state === 'running') {
        const execution = await this.db.getRepository('executions').findOne({ filterByTk: request.executionId });
        if (execution && typeof execution.status === 'number' && execution.status !== 0)
          await this.settle(request.id, request.executionId, null);
      } else if (request.state !== 'queued') {
        const execution = await this.db.getRepository('executions').findOne({ filterByTk: request.executionId });
        if (execution?.status !== 0) continue;
        const node = await this.db
          .getRepository('flow_nodes')
          .findOne({ filter: { workflowId: request.workflowId, type: KEY } });
        if (!node) continue;
        const otherJobs = await this.db
          .getRepository('jobs')
          .count({ filter: { executionId: request.executionId, nodeId: { $ne: node.id } } });
        if (otherJobs) continue;
        const job = await this.db
          .getRepository('jobs')
          .findOne({ filter: { executionId: request.executionId, nodeId: node.id }, sort: ['-id'] });
        if (!job) continue;
        if (job.status === JOB_STATUS.PENDING)
          await job.update({
            status: request.state === 'completed' ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR,
            result: { requestId: request.id },
          });
        await this.workflow.resume(job);
      } else if (Date.now() - new Date(request.createdAt).getTime() > 60_000) {
        const revision = (await this.db
          .getRepository('workflows')
          .findOne({ filterByTk: request.workflowId })) as WorkflowModel;
        if (revision?.enabled)
          await this.workflow.execute(
            revision,
            { data: request.id },
            { force: true, eventKey: `file-ocr:${request.id}` },
          );
      }
    }
  }
}

export function openStream(
  manager: Pick<PluginFileManagerServer, 'getFileStream'>,
  file: AttachmentModel,
  signal: AbortSignal,
) {
  return new Promise<Awaited<ReturnType<PluginFileManagerServer['getFileStream']>>>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(new Error('OCR download cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    manager
      .getFileStream(file)
      .then((result) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) {
          result.stream.destroy();
          return;
        }
        resolve(result);
      })
      .catch((error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      });
  });
}
