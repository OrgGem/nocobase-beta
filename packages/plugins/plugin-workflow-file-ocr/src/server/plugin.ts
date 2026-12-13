/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  type Processor,
  type FlowNodeModel,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type { AttachmentModel, PluginFileManagerServer } from '@nocobase/plugin-file-manager';
import { TesseractRunner } from './ocr/tesseract-runner';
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

interface OcrExecutionSummary {
  requestId: ID;
  attachmentId?: ID;
  filename?: string;
  size?: number | null;
  pageCount?: number;
  stage: string;
  startedAtIso: string;
  logs: string[];
}

function nowIso(): string {
  return new Date().toISOString();
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || 'OCR processing failed');
}

class FileOcrInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly owner: FileOcrPlugin,
  ) {
    super(workflow);
  }
  async run(_node: FlowNodeModel, _input: unknown, processor: Processor, _options?: { signal?: AbortSignal }) {
    const startedAt = Date.now();
    const startedAtIso = nowIso();
    const context = processor.execution.context as { data?: { id?: ID } | ID };
    const id =
      typeof context?.data === 'object' && context.data !== null ? context.data.id : (context?.data as ID | undefined);
    if (id == null) {
      const message = 'Missing fileOcrRequests id in workflow execution context';
      return {
        status: JOB_STATUS.ERROR,
        result: {
          error: message,
          _input: { requestId: null },
          _meta: { startedAt: startedAtIso, completedAt: nowIso(), durationMs: 0 },
          _error: { code: 'OCR_REQUEST_MISSING', stage: 'resolve_input', message },
        },
        log: `[${startedAtIso}] [ERROR] ${message}`,
      };
    }
    const initialLog = `[${startedAtIso}] [START] file-ocr queued (requestId=${String(id)})`;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: _node.id,
      nodeKey: _node.key,
      result: {
        requestId: id,
        _input: { requestId: id },
        _meta: { startedAt: startedAtIso },
      },
      log: initialLog,
    });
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
          async (error, summary) => {
            if (error) processor.logger.error('OCR request failed', { requestId: id, error });
            const execution = await this.workflow.db
              .getRepository('executions')
              .findOne({ filterByTk: processor.execution.id });
            if (execution?.status !== 0) return;
            const completedAtIso = nowIso();
            const durationMs = Math.max(0, Date.now() - startedAt);
            const errorMsg = error ? formatErrorMessage(error) : undefined;
            const stage = summary?.stage ?? 'ocr';
            const logs = summary?.logs?.length ? [...summary.logs] : [initialLog];
            logs.push(
              errorMsg
                ? `[${completedAtIso}] [ERROR] stage=${stage} (${durationMs}ms): ${errorMsg}`
                : `[${completedAtIso}] [RESOLVED] completed (${durationMs}ms) pages=${summary?.pageCount ?? 0}`,
            );
            await this.workflow.db.getRepository('jobs').update({
              filter: { id: job.id, status: JOB_STATUS.PENDING },
              values: {
                status: error ? JOB_STATUS.ERROR : JOB_STATUS.RESOLVED,
                result: {
                  requestId: id,
                  ...(summary?.attachmentId != null ? { attachmentId: summary.attachmentId } : {}),
                  ...(summary?.filename ? { filename: summary.filename } : {}),
                  ...(summary?.pageCount != null ? { pageCount: summary.pageCount } : {}),
                  durationMs,
                  _input: {
                    requestId: id,
                    attachmentId: summary?.attachmentId ?? null,
                    filename: summary?.filename ?? null,
                    size: summary?.size ?? null,
                  },
                  ...(errorMsg
                    ? {
                        error: errorMsg,
                        _error: { code: 'OCR_FAILED', stage, message: errorMsg },
                      }
                    : {
                        _outputSummary: {
                          attachmentId: summary?.attachmentId ?? null,
                          filename: summary?.filename ?? null,
                          pageCount: summary?.pageCount ?? 0,
                        },
                      }),
                  _meta: {
                    startedAt: summary?.startedAtIso ?? startedAtIso,
                    completedAt: completedAtIso,
                    durationMs,
                  },
                },
                log: logs.join('\n'),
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
  async install() {
    const collection = this.db.getCollection('attachmentOcrResults');
    if (collection) {
      await collection.sync();
    }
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
        runOcr: async (ctx, next) => {
          const attachmentId = extractOcrAttachmentId(ctx);
          if (!attachmentId) {
            ctx.throw(400, 'attachmentId must be a numeric attachment record id');
          }
          const attachment = await this.loadAuthorizedAttachment(ctx, attachmentId);
          await this.request(attachment.id ?? attachmentId);
          const ocrRecord = await this.getOcrResultByAttachmentId(attachmentId);
          ctx.body = {
            ok: true,
            data: this.serializeOcrResult(ocrRecord, attachmentId),
          };
          await next();
        },
        getOcrStatus: async (ctx, next) => {
          const attachmentId = extractOcrAttachmentId(ctx);
          if (!attachmentId) {
            ctx.throw(400, 'attachmentId must be a numeric attachment record id');
          }
          await this.loadAuthorizedAttachment(ctx, attachmentId);
          const ocrRecord = await this.getOcrResultByAttachmentId(attachmentId);
          ctx.body = {
            data: this.serializeOcrResult(ocrRecord, attachmentId),
          };
          await next();
        },
      },
    });
    this.app.acl.allow('workflowFileOcr', ['recoverLegacy', 'runOcr', 'getOcrStatus'], 'loggedIn');
    this.app.on('afterStart', this.start);
    (this.stop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener('beforeStop', this.stop);
    this.app.on('beforeDestroy', this.destroy);
  }

  private async loadAuthorizedAttachment(ctx: Context, attachmentId: ID) {
    const currentUser = ctx.state.currentUser as { id?: ID; roles?: Array<string | { name?: string }> } | undefined;
    if (!currentUser) {
      ctx.throw(401, 'Unauthorized');
    }

    const repo = ctx.db.getRepository('attachments');
    const attachment = (await repo.findOne({ filterByTk: attachmentId })) as
      | (Record<string, unknown> & { id?: ID; get?: (key: string) => unknown })
      | null;
    if (!attachment) {
      ctx.throw(404, 'Attachment not found');
    }

    const createdById = typeof attachment.get === 'function' ? attachment.get('createdById') : attachment.createdById;
    const currentRoles: string[] =
      Array.isArray(ctx.state.currentRoles) && ctx.state.currentRoles.length > 0
        ? ctx.state.currentRoles
        : ctx.state.currentRole
          ? [String(ctx.state.currentRole)]
          : [];
    const userRoles = currentUser.roles || [];
    const isOwner = createdById != null && String(createdById) === String(currentUser.id);
    const isAdmin =
      currentRoles.includes('root') ||
      currentRoles.includes('admin') ||
      userRoles.some((role) =>
        typeof role === 'string'
          ? role === 'root' || role === 'admin'
          : role?.name === 'root' || role?.name === 'admin',
      );

    if (!isOwner && !isAdmin) {
      const hasAclAccess = currentRoles.some((role) =>
        Boolean(
          this.app.acl.can({ role, resource: 'attachments', action: 'get' }) ||
            this.app.acl.can({ role, resource: 'attachments', action: 'view' }) ||
            this.app.acl.can({ role, resource: 'attachmentOcrResults', action: 'get' }) ||
            this.app.acl.can({ role, resource: 'attachmentOcrResults', action: 'view' }),
        ),
      );
      if (!hasAclAccess) {
        ctx.throw(403, 'Permission denied: you do not have permission to access this attachment');
      }
    }

    return attachment;
  }

  private async getOcrResultByAttachmentId(attachmentId: ID) {
    const repo = this.db.getRepository('attachmentOcrResults');
    if (!repo) {
      return null;
    }

    return repo.findOne({
      filter: {
        attachmentId,
      },
      appends: ['attachment'],
    });
  }

  private serializeOcrResult(
    record: { toJSON?: () => Record<string, unknown> } | Record<string, unknown> | null,
    attachmentId: ID,
  ) {
    if (!record) {
      return {
        attachmentId,
        status: 'no-ocr',
        data: null,
        error: null,
      };
    }

    const json = typeof record.toJSON === 'function' ? record.toJSON() : (record as Record<string, unknown>);
    return {
      id: json.id,
      attachmentId: (json.attachmentId as ID | undefined) ?? attachmentId,
      status: (json.status as string | undefined) || 'no-ocr',
      data: json.data ?? null,
      error: (json.error as string | null | undefined) ?? null,
    };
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

  // Enqueue or deduplicate an OCR request for an authorized attachment.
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
    complete?: (error?: unknown, summary?: OcrExecutionSummary) => Promise<void>,
  ) {
    if (this.stopping) throw new Error('OCR worker is stopping');
    const startedAtIso = nowIso();
    const summary: OcrExecutionSummary = {
      requestId: id,
      stage: 'claim_request',
      startedAtIso,
      logs: [`[${startedAtIso}] [START] file-ocr started (requestId=${String(id)})`],
    };
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, TIMEOUT);
    const work = this.run(id, executionId, workflowId, controller.signal, summary).then(
      () => complete?.(undefined, summary),
      (error: unknown) => {
        if (complete) return complete(error, summary);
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

  private async run(id: ID, executionId: ID, workflowId: ID, signal: AbortSignal, summary: OcrExecutionSummary) {
    const requests = this.db.getRepository('fileOcrRequests');
    const claimed = await this.db.sequelize.transaction(async (transaction) => {
      const request = await requests.findOne({ filterByTk: id, transaction, lock: transaction.LOCK.UPDATE });
      if (!request || String(request.workflowId) !== String(workflowId) || request.state !== 'queued') return null;
      await request.update({ state: 'running', executionId }, { transaction });
      return request;
    });
    if (!claimed) throw new Error('OCR request is already owned or not bound to this workflow');
    summary.attachmentId = claimed.attachmentId as ID;
    summary.logs.push(`[${nowIso()}] [CLAIM] claimed request attachmentId=${String(claimed.attachmentId)}`);
    let directory: string | undefined;
    let release: (() => void | Promise<void>) | undefined;
    try {
      summary.stage = 'acquire_capacity';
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
      summary.stage = 'check_dependencies';
      await this.checkDependencies(signal);
      summary.stage = 'load_attachment';
      const file = await this.db.getRepository('attachments').findOne({ filterByTk: claimed.attachmentId });
      if (!file || sourceVersion(file) !== claimed.source) throw new Error('OCR source changed');
      summary.filename = String(file.filename || '');
      summary.size = typeof file.size === 'number' ? file.size : null;
      summary.logs.push(
        `[${nowIso()}] [DOWNLOAD] streaming attachment "${summary.filename}" (size=${summary.size ?? 'unknown'})`,
      );
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-file-ocr-'));
      const target = path.join(
        directory,
        String(file.filename).toLowerCase().endsWith('.pdf') ? 'input.pdf' : 'input.image',
      );
      summary.stage = 'download_file';
      const manager = this.app.pm.get<PluginFileManagerServer>('file-manager');
      const { stream } = await openStream(manager, file as AttachmentModel, signal);
      await pipeline(stream, byteLimit(), createWriteStream(target), { signal });
      summary.stage = 'run_ocr';
      summary.logs.push(`[${nowIso()}] [OCR] executing Tesseract OCR`);
      const result = await new TesseractRunner().runOcr(target, claimed.attachmentId, signal);
      const pages = (result as { pages?: unknown[] } | null)?.pages;
      summary.pageCount = Array.isArray(pages) ? pages.length : 0;
      signal.throwIfAborted();
      summary.stage = 'settle';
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
        if (job.status === JOB_STATUS.PENDING) {
          const completed = request.state === 'completed';
          const settledAtIso = nowIso();
          const reconcileError = completed
            ? undefined
            : `OCR request ended in state "${String(request.state)}" during reconciliation`;
          await job.update({
            status: completed ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR,
            result: {
              requestId: request.id,
              ...(request.attachmentId != null ? { attachmentId: request.attachmentId } : {}),
              _input: { requestId: request.id, attachmentId: request.attachmentId ?? null },
              ...(reconcileError
                ? {
                    error: reconcileError,
                    _error: { code: 'OCR_RECONCILED_FAILED', stage: 'reconcile', message: reconcileError },
                  }
                : { _outputSummary: { attachmentId: request.attachmentId ?? null, reconciled: true } }),
              _meta: { completedAt: settledAtIso, reconciled: true },
            },
            log: [
              typeof job.log === 'string' && job.log ? job.log : null,
              `[${settledAtIso}] [RECONCILE] settled from request state=${String(request.state)}`,
            ]
              .filter(Boolean)
              .join('\n'),
          });
        }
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

function normalizeOcrAttachmentId(value: unknown): ID | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) ? trimmed : null;
  }

  return null;
}

function extractOcrAttachmentId(ctx: Context): ID | null {
  const params = (ctx.action?.params || {}) as Record<string, unknown>;
  const values = (params.values || {}) as Record<string, unknown>;
  const reqQuery = (ctx.request?.query || {}) as Record<string, unknown>;
  const reqBody = (ctx.request?.body || {}) as Record<string, unknown>;
  const rawAttachmentId = values.attachmentId ?? params.attachmentId ?? reqQuery.attachmentId ?? reqBody.attachmentId;
  return normalizeOcrAttachmentId(rawAttachmentId);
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
