/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { Op } from 'sequelize';
import { Plugin } from '@nocobase/server';
import { LockAcquireError } from '@nocobase/lock-manager';
import WorkflowPlugin, {
  Instruction,
  abortExecution,
  getExecutionLockKey,
  EXECUTION_REASON,
  JOB_STATUS,
  EXECUTION_STATUS,
  type Processor,
  type FlowNodeModel,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type KnowledgeBasePlugin from '../../../plugin-knowledge-base/src/server';
import type { Stage, Summary, VectorizationRun } from '../../../plugin-knowledge-base/src/server';
import { assertSafeWorkflow, setupWorkflow } from './provision';
import { guardManagedWorkflowActions } from './guards';
import { WORKFLOW_KEY } from './templates';

const RUNS = 'aiKnowledgeBaseVectorizationRuns';
const REQUESTS = 'aiKnowledgeBaseVectorizationRequests';
const CONCURRENCY = Math.max(
  1,
  Math.min(16, Number.parseInt(process.env.KB_DOCUMENT_WORKER_CONCURRENCY ?? '2', 10) || 2),
);
const stages: Stage[] = ['prepare', 'extract', 'split', 'batch', 'activate', 'finalize'];

function nowIso(): string {
  return new Date().toISOString();
}

function sanitizeKbErrorMessage(error: unknown, fallbackCode: string): string {
  const raw = error instanceof Error && error.message ? error.message : fallbackCode;
  return raw
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .slice(0, 500);
}

class VectorizeInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private owner: KnowledgeBaseWorkflowPlugin,
    private stage: Stage,
  ) {
    super(workflow);
  }
  async run(node: FlowNodeModel, _input: unknown, processor: Processor) {
    const startedAtIso = nowIso();
    const context = processor.execution.context as { data?: { id?: string } };
    const requestId = context?.data?.id;
    if (!requestId) {
      const message = 'Missing vectorization request id in workflow execution context';
      return {
        status: JOB_STATUS.ERROR,
        result: {
          code: 'KB_REQUEST_MISSING',
          stage: this.stage,
          error: message,
          _input: { requestId: null, stage: this.stage },
          _meta: { startedAt: startedAtIso, completedAt: nowIso(), durationMs: 0 },
          _error: { code: 'KB_REQUEST_MISSING', stage: this.stage, message },
        },
        log: `[${startedAtIso}] [ERROR] stage=${this.stage}: ${message}`,
      };
    }
    const config = processor.getParsedValue(node.config, node.id) as { batch?: number };
    const batchLabel = this.stage === 'batch' && config.batch != null ? ` batch=${String(config.batch)}` : '';
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      result: {
        requestId,
        stage: this.stage,
        ...(this.stage === 'batch' ? { batch: config.batch } : {}),
        _input: {
          requestId,
          stage: this.stage,
          ...(this.stage === 'batch' ? { batch: config.batch ?? null } : {}),
        },
        _meta: { startedAt: startedAtIso },
      },
      log: `[${startedAtIso}] [START] kb-vectorize-${this.stage} queued (requestId=${requestId}${batchLabel})`,
    });
    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }
    this.owner
      .runJob(
        String(job.id),
        String(processor.execution.id),
        String(processor.execution.workflowId),
        requestId,
        this.stage,
        config.batch,
        abort.signal,
      )
      .finally(() => abort.dispose())
      .catch(() => {
        processor.logger.error('Knowledge Base workflow completion could not be recorded');
      });
  }
  async resume(_node: FlowNodeModel, job: { status: number; result?: unknown }) {
    return job;
  }
}

export default class KnowledgeBaseWorkflowPlugin extends Plugin {
  private workflow!: WorkflowPlugin;
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private stopping = false;
  private active = new Map<string, { controller: AbortController; work: Promise<void> }>();
  private cursor = '';
  private executionCursor = '0';

  get domain(): KnowledgeBasePlugin {
    return this.app.pm.get('plugin-knowledge-base');
  }

  async load() {
    this.workflow = this.app.pm.get('workflow');
    for (const stage of stages)
      this.workflow.registerInstruction(`kb-vectorize-${stage}`, new VectorizeInstruction(this.workflow, this, stage));
    this.app.resourceManager.define({
      name: 'workflowKnowledgeBase',
      actions: {
        setup: async (ctx, next) => {
          if (!ctx.state.currentRoles?.includes('root')) ctx.throw(403);
          ctx.body = await setupWorkflow(this.app, this.workflow);
          await next();
        },
        status: async (ctx, next) => {
          if (!ctx.state.currentRoles?.includes('root')) ctx.throw(403);
          const flow = await this.activeRevision();
          ctx.body = { enabled: Boolean(flow), workflowId: flow?.id ?? null };
          await next();
        },
      },
    });
    this.app.resourceManager.use((ctx, next) => guardManagedWorkflowActions(ctx as Context, next));
    this.app.acl.allow('workflowKnowledgeBase', ['setup', 'status'], 'loggedIn');
    this.app.on('afterStart', this.start);
    (this.stop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener('beforeStop', this.stop);
    this.app.on('beforeDestroy', this.destroy);
  }

  async activeRevision() {
    if (!this.domain?.vectorizationWorkflow) return null;
    const flow = await this.db.getRepository('workflows').findOne({ filter: { key: WORKFLOW_KEY, enabled: true } });
    return flow && (await assertSafeWorkflow(this.app, flow.id)) ? (flow as WorkflowModel) : null;
  }

  private start = async () => {
    this.stopping = false;
    if (!this.domain?.vectorizationWorkflow) return;
    try {
      await setupWorkflow(this.app, this.workflow);
    } catch {
      this.log.warn('Knowledge Base workflow is unavailable; requests remain queued');
    }
    this.timer ??= setInterval(() => {
      this.tick().catch(() => this.log.error('Knowledge Base workflow reconciliation failed'));
    }, 10000);
    this.timer.unref();
    await this.tick();
  };

  tick = async () => {
    if (this.stopping || !this.workflow.serving() || !this.domain?.vectorizationWorkflow) return;
    if (!this.reconciling)
      this.reconciling = this.reconcile().finally(() => {
        this.reconciling = undefined;
      });
    await this.reconciling;
  };

  private stop = async () => {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const { controller } of this.active.values()) controller.abort();
    await Promise.allSettled([...this.active.values()].map(({ work }) => work));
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

  async runJob(
    jobId: string,
    executionId: string,
    workflowId: string,
    requestId: string,
    stage: Stage,
    batch?: number,
    signal?: AbortSignal,
  ) {
    if (this.stopping || this.active.has(jobId) || this.active.size >= CONCURRENCY) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const work = this.processJob(jobId, executionId, workflowId, requestId, stage, batch, controller.signal);
    this.active.set(jobId, { controller, work });
    try {
      await work;
    } finally {
      signal?.removeEventListener('abort', abort);
      this.active.delete(jobId);
    }
  }

  private async processJob(
    jobId: string,
    executionId: string,
    workflowId: string,
    requestId: string,
    stage: Stage,
    batch: number | undefined,
    signal: AbortSignal,
  ) {
    // The distributed run lock in the domain serializes live work and crash recovery on different nodes.
    const request = await this.db.getRepository(REQUESTS).findOne({ filterByTk: requestId });
    if (!request || String(request.workflowId) !== workflowId || !(await assertSafeWorkflow(this.app, workflowId)))
      return;
    const runs = this.db.getCollection(RUNS).model;
    await runs.update(
      { executionId },
      {
        where: {
          id: request.runId,
          attempt: request.attempt,
          workflowId,
          executionId: null,
          activeKey: { [Op.ne]: null },
        },
      },
    );
    const startedAt = Date.now();
    const startedAtIso = nowIso();
    const run = await this.domain.vectorizationWorkflow.get(String(request.runId));
    const logs: string[] = [
      `[${startedAtIso}] [START] stage=${stage} runId=${run.id} documentId=${run.documentId} attempt=${String(
        run.attempt,
      )}${batch != null ? ` batch=${String(batch)}` : ''}`,
    ];
    let domainSummary: Summary = { runId: run.id };
    let errorPayload: { code: string; stage: Stage; message: string } | undefined;
    let status: number = JOB_STATUS.RESOLVED;
    try {
      if (run.executionId !== executionId || run.attempt !== request.attempt) throw new Error('KB_RUN_SUPERSEDED');
      domainSummary = await this.domain.vectorizationWorkflow.execute(run.id, executionId, stage, batch, signal);
    } catch (error) {
      if (error instanceof Error && error.name === 'VectorizationBusy') return;
      if (signal.aborted || this.stopping) return;
      status = JOB_STATUS.ERROR;
      const known = new Set([
        'KB_SOURCE_MISSING',
        'KB_SOURCE_CHANGED',
        'KB_SOURCE_TOO_LARGE',
        'KB_SOURCE_OUTSIDE_STORAGE',
        'KB_TOO_MANY_CHUNKS',
        'KB_CONFIG_CHANGED',
        'KB_INVALID_EMBEDDINGS',
        'KB_INVALID_BATCH',
        'KB_PROVIDER_NOT_SUPPORTED',
        'KB_CHECKPOINT_MISSING',
        'KB_RUN_SUPERSEDED',
      ]);
      const code = error instanceof Error && known.has(error.message) ? error.message : 'KB_VECTORIZATION_FAILED';
      const safeMessage = sanitizeKbErrorMessage(error, code);
      domainSummary = { runId: run.id, code, error: safeMessage };
      errorPayload = { code, stage, message: safeMessage };
      this.log.warn('Knowledge Base vectorization stage failed', { runId: run.id, stage, code, error: safeMessage });
    }
    if (signal.aborted || this.stopping) return;
    const execution = await this.db.getRepository('executions').findOne({ filterByTk: executionId });
    if (execution?.status !== EXECUTION_STATUS.STARTED) return;
    const completedAtIso = nowIso();
    const durationMs = Math.max(0, Date.now() - startedAt);
    logs.push(
      errorPayload
        ? `[${completedAtIso}] [ERROR] stage=${stage} code=${errorPayload.code} (${durationMs}ms): ${errorPayload.message}`
        : `[${completedAtIso}] [RESOLVED] stage=${stage} (${durationMs}ms)${
            typeof domainSummary.chunkCount === 'number' ? ` chunkCount=${String(domainSummary.chunkCount)}` : ''
          }${Array.isArray(domainSummary.batches) ? ` batches=${String(domainSummary.batches.length)}` : ''}`,
    );
    const jobResult = {
      ...domainSummary,
      stage,
      ...(batch != null ? { batch } : {}),
      durationMs,
      _input: {
        requestId,
        runId: run.id,
        documentId: run.documentId,
        knowledgeBaseId: run.knowledgeBaseId,
        attempt: run.attempt,
        stage,
        ...(batch != null ? { batch } : {}),
      },
      ...(errorPayload
        ? { _error: errorPayload }
        : {
            _outputSummary: {
              stage,
              ...(typeof domainSummary.chunkCount === 'number' ? { chunkCount: domainSummary.chunkCount } : {}),
              ...(Array.isArray(domainSummary.batches) ? { batchCount: domainSummary.batches.length } : {}),
            },
          }),
      _meta: { startedAt: startedAtIso, completedAt: completedAtIso, durationMs },
    };
    await this.db.getRepository('jobs').update({
      filter: { id: jobId, status: JOB_STATUS.PENDING },
      values: { status, result: jobResult, log: logs.join('\n') },
    });
    const job = await this.db.getRepository('jobs').findOne({ filterByTk: jobId });
    if (job && !this.stopping) await this.workflow.resume(job);
  }

  private async reconcile() {
    const lock = await this.app.lockManager.tryAcquire('kb-vectorization:reconcile', 1000).catch((error: unknown) => {
      if (error instanceof LockAcquireError) return null;
      throw error;
    });
    if (!lock) return;
    await lock.runExclusive(async () => {
      await this.reconcileCancelledExecutions();
      const flow = await this.activeRevision();
      if (!flow) return;
      await this.domain.indexLifecycle.sweep();
      // Repair pre-upgrade pending documents and the gap of callers that did not supply a transaction.
      const documents = await this.db.getRepository('aiKnowledgeBaseDocuments').find({
        filter: {
          status: ['pending', 'retrying', 'processing'],
          indexDeleted: { $isFalsy: true },
          id: { $gt: this.cursor },
        },
        sort: ['id'],
        limit: 50,
      });
      for (const document of documents) {
        this.cursor = String(document.id);
        const existing = await this.db.getRepository(RUNS).findOne({ filter: { documentId: String(document.id) } });
        if (!existing) {
          if (document.status === 'processing') {
            const recovered = await this.domain.indexLifecycle.recoverAbandoned(
              String(document.id),
              new Date(Date.now() - 60 * 60 * 1000),
            );
            if (!recovered) continue;
          }
          await this.domain.vectorizationWorkflow.request(String(document.id));
        }
      }
      if (documents.length < 50) this.cursor = '';
      // Stable pagination prevents a permanently blocked run from starving later documents.
      let after = '';
      while (!this.stopping) {
        const rows = await this.db.getRepository(RUNS).find({
          filter: { activeKey: { $ne: null }, id: { $gt: after } },
          sort: ['id'],
          limit: 50,
        });
        for (const row of rows) {
          if (this.stopping) break;
          after = String(row.id);
          await this.reconcileRun(row.toJSON() as VectorizationRun, flow);
        }
        if (rows.length < 50) break;
      }
    }, 120000);
  }

  private async reconcileCancelledExecutions() {
    const executions = await this.db.getRepository('executions').find({
      filter: { key: WORKFLOW_KEY, id: { $gt: this.executionCursor }, $or: [{ status: 0 }, { status: null }] },
      sort: ['id'],
      limit: 50,
    });
    for (const execution of executions) {
      this.executionCursor = String(execution.id);
      const context = execution.context as { data?: { runId?: string } };
      if (!context?.data?.runId) continue;
      const run = await this.db
        .getRepository(RUNS)
        .findOne({ filterByTk: context.data.runId, fields: ['id', 'activeKey', 'status'] });
      if (run?.activeKey || (run && run.status !== 'cancelled')) continue;
      const lock = await this.app.lockManager.tryAcquire(getExecutionLockKey(execution.id), 1000).catch(() => null);
      if (!lock) continue;
      await lock.runExclusive(
        () => abortExecution(this.workflow, execution, { reason: EXECUTION_REASON.MANUAL_CANCEL }),
        30000,
      );
    }
    if (executions.length < 50) this.executionCursor = '0';
  }

  private async reconcileRun(run: VectorizationRun, flow: WorkflowModel) {
    if (run.nextRetryAt && new Date(run.nextRetryAt).getTime() > Date.now()) return;
    if (run.workflowId && String(run.workflowId) !== String(flow.id)) return;
    const requests = this.db.getRepository(REQUESTS);
    let request = await requests.findOne({ filter: { runId: run.id, attempt: run.attempt } });
    if (!request || (run.status === 'queued' && run.errorCode)) {
      await this.db.sequelize.transaction(async (transaction) => {
        const row = await this.db
          .getRepository(RUNS)
          .findOne({ filterByTk: run.id, transaction, lock: transaction.LOCK.UPDATE });
        if (!row?.activeKey || row.executionId || row.attempt !== run.attempt) return;
        await row.update(
          { attempt: run.attempt + 1, workflowId: String(flow.id), nextRetryAt: null, errorCode: null },
          { transaction },
        );
        request = await requests.create({
          values: { runId: run.id, attempt: run.attempt + 1, workflowId: String(flow.id) },
          transaction,
        });
      });
      return;
    }
    let execution = run.executionId
      ? await this.db.getRepository('executions').findOne({ filterByTk: run.executionId })
      : null;
    if (!execution)
      execution = await this.db.getRepository('executions').findOne({
        filter: { workflowId: flow.id, 'context.data.id': request.id },
        sort: ['id'],
      });
    if (!execution) {
      if (Date.now() - new Date(request.createdAt).getTime() < 15000) return;
      // Recover a committed outbox request whose native afterCommit dispatch was lost.
      await this.workflow.trigger(
        flow,
        { data: { id: request.id, runId: run.id, attempt: request.attempt } },
        { eventKey: String(request.id) },
      );
      return;
    }
    if (execution.status === EXECUTION_STATUS.QUEUEING) {
      await this.workflow.start(execution);
      return;
    }
    if (execution.status !== EXECUTION_STATUS.STARTED) {
      // Remove only the dispatched marker. Domain checkpoints and the pinned index revision survive retries.
      await this.domain.vectorizationWorkflow.retryOrFail(run.id);
      return;
    }
    const jobs = await this.db
      .getRepository('jobs')
      .find({ filter: { executionId: execution.id, status: JOB_STATUS.PENDING } });
    for (const job of jobs) {
      const saved = job.result as { requestId?: string; stage?: Stage; batch?: number } | null;
      if (
        !saved?.stage ||
        !stages.includes(saved.stage) ||
        saved.requestId !== String(request.id) ||
        this.active.has(String(job.id))
      )
        continue;
      this.runJob(
        String(job.id),
        String(execution.id),
        String(flow.id),
        String(request.id),
        saved.stage,
        saved.batch,
      ).catch(() => this.log.error('Knowledge Base checkpoint recovery failed'));
    }
  }
}
