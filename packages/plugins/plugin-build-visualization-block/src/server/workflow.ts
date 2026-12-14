/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'crypto';
import type { Application } from '@nocobase/server';
import { Op, Transaction } from '@nocobase/database';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  EXECUTION_STATUS,
  EXECUTION_REASON,
  abortExecution,
  getExecutionLockKey,
  isLockAcquireError,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
  type ExecutionModel,
} from '@nocobase/plugin-workflow';
import { WORKFLOW_KEY, RUNS_COLLECTION, STAGES, NAMESPACE } from '../shared/workflow';
import { executeStage, commitStage, syncTerminal, recoverLegacy } from './workflow-domain';

type ID = string | number;
const LEASE_MS = 90_000;
const TIMEOUT_MS = 30 * 60_000;

export class ManagedInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: WorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor) {
    if (processor.isInstructionSync(node)) {
      return {
        status: JOB_STATUS.ERROR,
        result: { error: this.service.t('This node requires an asynchronous workflow') },
      };
    }
    const data = processor.execution.context?.data;
    const runId = typeof data === 'object' && data ? data.id : data;
    if (typeof runId !== 'string' && typeof runId !== 'number') {
      return { status: JOB_STATUS.ERROR, result: { error: this.service.t('Workflow request not found') } };
    }
    const run = await this.service.app.db.getRepository(RUNS_COLLECTION).findOne({ filterByTk: runId });
    if (
      !run ||
      String(run.get('workflowId')) !== String(processor.execution.workflowId) ||
      (run.get('executionId') && String(run.get('executionId')) !== String(processor.execution.id))
    ) {
      return {
        status: JOB_STATUS.ERROR,
        result: { error: this.service.t('Workflow request does not belong to this execution') },
      };
    }
    const [bound] = await this.service.app.db.getCollection(RUNS_COLLECTION).model.update(
      { executionId: processor.execution.id },
      {
        where: {
          id: runId,
          state: { [Op.in]: ['queued', 'running'] },
          [Op.or]: [{ executionId: null }, { executionId: processor.execution.id }],
        },
      },
    );
    if (!bound) return { status: JOB_STATUS.CANCELED };
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prevJob?.id ?? null,
      result: { runId: String(runId) },
    });
    await processor.exit();
    this.service.launch(job.id);
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

/** SQL outbox and recovery for native workflow jobs. No separate business queue is consumed here. */
export class WorkflowService {
  workflow?: WorkflowPlugin;
  private timer?: NodeJS.Timeout;
  private tick?: Promise<void>;
  private stopping = false;
  private cursor?: string;
  private active = new Map<string, { controller: AbortController; work: Promise<void> }>();

  constructor(readonly app: Application) {}

  t(key: string) {
    return String(this.app.i18n.t(key, { ns: NAMESPACE }));
  }

  load() {
    this.workflow = this.app.pm?.get<WorkflowPlugin>('workflow');
    if (!this.workflow) return;
    for (const stage of STAGES)
      this.workflow.registerInstruction(stage.type, new ManagedInstruction(this.workflow, this));
  }

  async provision() {
    if (!this.workflow) return;
    const lock = await this.app.lockManager.tryAcquire(WORKFLOW_KEY + ':provision', 30_000);
    return lock.runExclusive(async () => {
      const repo = this.app.db.getRepository('workflows');
      const existing = await repo.findOne({ filter: { key: WORKFLOW_KEY }, sort: ['-current', '-id'] });
      if (existing) return existing as WorkflowModel;
      return this.app.db.sequelize.transaction(
        { type: this.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
        async (transaction) => {
          const flow = (await repo.create({
            values: {
              key: WORKFLOW_KEY,
              title: this.t('Build Visualization Block'),
              type: 'collection',
              enabled: false,
              current: true,
              sync: false,
              config: { collection: RUNS_COLLECTION, mode: 1, condition: { workflowKey: { $eq: WORKFLOW_KEY } } },
              options: { timeout: TIMEOUT_MS },
            },
            transaction,
          })) as WorkflowModel;
          let previous: FlowNodeModel | undefined;
          for (const stage of STAGES) {
            const node = (await flow.createNode(
              {
                type: stage.type,
                key: stage.type,
                title: this.t(stage.title),
                config: {},
                upstreamId: previous?.id ?? null,
              },
              { transaction },
            )) as FlowNodeModel;
            if (previous) await previous.update({ downstreamId: node.id }, { transaction });
            previous = node;
          }
          await flow.update({ enabled: true }, { transaction });
          return flow;
        },
      );
    }, 60_000);
  }

  async requireFlow() {
    if (this.stopping || !this.workflow)
      throw Object.assign(new Error(this.t('Managed workflow is unavailable or disabled')), { status: 503 });
    await this.provision();
    const flow = (await this.app.db.getRepository('workflows').findOne({
      filter: { key: WORKFLOW_KEY, current: true, enabled: true },
    })) as WorkflowModel | null;
    if (!flow || flow.sync)
      throw Object.assign(new Error(this.t('Managed workflow is unavailable or disabled')), { status: 503 });
    return flow;
  }

  async enqueue(
    targetId: ID,
    input: Record<string, unknown>,
    runId: string,
    transaction: Transaction,
    flow: WorkflowModel,
  ) {
    return this.app.db.getRepository(RUNS_COLLECTION).create({
      values: {
        id: runId,
        targetId: String(targetId),
        input,
        workflowKey: WORKFLOW_KEY,
        workflowId: flow.id,
        state: 'queued',
      },
      transaction,
    });
  }

  async start() {
    this.stopping = false;
    if (!this.workflow) return;
    try {
      const flow = await this.provision();
      if (flow?.enabled) await recoverLegacy(this);
    } catch (error: unknown) {
      this.app.logger.error(NAMESPACE + ': startup recovery failed', { error });
    }
    this.timer ??= setInterval(() => {
      if (this.tick || this.stopping || !this.workflow?.serving()) return;
      this.tick = this.reconcile()
        .catch((error: unknown) => {
          this.app.logger.error(NAMESPACE + ': recovery failed', { error });
        })
        .finally(() => {
          this.tick = undefined;
        });
    }, 30_000);
    this.timer.unref?.();
  }

  async stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const entry of this.active.values()) entry.controller.abort();
    await this.tick;
    await Promise.allSettled([...this.active.values()].map((entry) => entry.work));
  }

  status() {
    return {
      running: Boolean(this.workflow) && !this.stopping,
      processing: this.active.size > 0,
      engine: 'workflow',
      workerId: this.app.name,
      intervalMs: 30_000,
      workerMode: process.env.WORKER_MODE || null,
    };
  }

  launch(jobId: ID) {
    const key = String(jobId);
    if (this.stopping || this.active.has(key) || this.active.size >= 2 || !this.workflow?.serving()) return;
    const controller = new AbortController();
    const work = this.process(jobId, controller)
      .catch((error: unknown) => {
        this.app.logger.error(NAMESPACE + ': workflow job failed', { jobId, error });
      })
      .finally(() => {
        this.active.delete(key);
      });
    this.active.set(key, { controller, work });
  }

  async process(jobId: ID, controller = new AbortController()) {
    const workflow = this.workflow;
    if (!workflow || this.stopping) return;
    const jobs = this.app.db.getRepository('jobs');
    const job = (await jobs.findOne({ filterByTk: jobId })) as JobModel | null;
    if (!job || job.status !== JOB_STATUS.PENDING) return;
    const execution = await job.getExecution();
    if (
      !execution ||
      (await workflow.abortExecutionIfExpired(execution)) ||
      execution.status !== EXECUTION_STATUS.STARTED
    )
      return;
    const node = (await this.app.db
      .getRepository('flow_nodes')
      .findOne({ filterByTk: job.nodeId })) as FlowNodeModel | null;
    if (!node || !STAGES.some((stage) => stage.type === node.type)) return;
    const runId = String(job.result?.runId ?? '');
    const runs = this.app.db.getRepository(RUNS_COLLECTION);
    const token = randomUUID();
    const [claimed] = await this.app.db.getCollection(RUNS_COLLECTION).model.update(
      {
        state: 'running',
        executionId: execution.id,
        jobId,
        leaseToken: token,
        leaseUntil: new Date(Date.now() + LEASE_MS),
      },
      {
        where: {
          id: runId,
          workflowId: execution.workflowId,
          state: { [Op.in]: ['queued', 'running'] },
          [Op.and]: [
            { [Op.or]: [{ executionId: null }, { executionId: execution.id }] },
            { [Op.or]: [{ leaseUntil: null }, { leaseUntil: { [Op.lt]: new Date() } }] },
          ],
        },
      },
    );
    if (!claimed) return;
    const run = await runs.findOne({ filterByTk: runId });
    const heartbeat = setInterval(() => {
      this.renew(runId, token, execution.id)
        .then((owned) => {
          if (!owned) controller.abort();
        })
        .catch(() => controller.abort());
    }, 20_000);
    heartbeat.unref?.();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let result: unknown;
    let status: number = JOB_STATUS.RESOLVED;
    try {
      let upstream = job.upstreamId ? await jobs.findOne({ filterByTk: job.upstreamId }) : null;
      const stageIndex = STAGES.findIndex((stage) => stage.type === node.type);
      const expectedType = STAGES[stageIndex - 1]?.type;
      if (expectedType) {
        // Native instructions need not populate Job.upstreamId. Follow the configured node chain instead.
        let upstreamNodeId = node.upstreamId;
        const visited = new Set<string>();
        upstream = null;
        while (upstreamNodeId) {
          if (visited.has(String(upstreamNodeId))) throw new Error(this.t('Workflow stage input is invalid'));
          visited.add(String(upstreamNodeId));
          const upstreamNode = await this.app.db.getRepository('flow_nodes').findOne({ filterByTk: upstreamNodeId });
          if (!upstreamNode) break;
          if (upstreamNode.get('type') === expectedType) {
            upstream = await jobs.findOne({
              filter: { executionId: execution.id, nodeId: upstreamNode.id, status: JOB_STATUS.RESOLVED },
              sort: ['-id'],
            });
            break;
          }
          upstreamNodeId = upstreamNode.get('upstreamId');
        }
      }
      result = await executeStage(this, node.type, run, upstream?.get('result'), controller.signal);
      controller.signal.throwIfAborted();
    } catch (error) {
      if (this.stopping) return;
      status = JOB_STATUS.ERROR;
      result = { error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      if (this.stopping)
        await this.app.db
          .getCollection(RUNS_COLLECTION)
          .model.update({ leaseToken: null, leaseUntil: null }, { where: { id: runId, leaseToken: token } });
    }
    try {
      const lock = await this.app.lockManager.tryAcquire(getExecutionLockKey(execution.id), 10_000);
      await lock.runExclusive(async () => {
        await execution.reload();
        if ((await workflow.abortExecutionIfExpired(execution)) || execution.status !== EXECUTION_STATUS.STARTED)
          return;
        await this.app.db.sequelize.transaction(
          { type: this.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
          async (transaction) => {
            const owned = await runs.findOne({
              filter: { id: runId, leaseToken: token, state: 'running' },
              transaction,
              lock: true,
            });
            const freshJob = (await jobs.findOne({ filterByTk: jobId, transaction, lock: true })) as JobModel;
            if (!owned || freshJob.status !== JOB_STATUS.PENDING) return;
            if (status === JOB_STATUS.RESOLVED) {
              if (!(await commitStage(this, node.type, owned, result, transaction))) status = JOB_STATUS.CANCELED;
            } else await syncTerminal(this, owned, EXECUTION_STATUS.ERROR, result, transaction);
            await freshJob.update({ status, result }, { transaction });
            await owned.update({ leaseToken: null, leaseUntil: null }, { transaction });
          },
        );
      }, 60_000);
      await job.reload();
      if (job.status !== JOB_STATUS.PENDING) await workflow.resume(job);
    } finally {
      await this.app.db
        .getCollection(RUNS_COLLECTION)
        .model.update({ leaseToken: null, leaseUntil: null }, { where: { id: runId, leaseToken: token } });
    }
  }

  private async renew(runId: string, token: string, executionId: ID) {
    const execution = (await this.app.db
      .getRepository('executions')
      .findOne({ filterByTk: executionId })) as ExecutionModel;
    if (
      !execution ||
      (await this.workflow.abortExecutionIfExpired(execution)) ||
      execution.status !== EXECUTION_STATUS.STARTED
    )
      return false;
    const [count] = await this.app.db
      .getCollection(RUNS_COLLECTION)
      .model.update(
        { leaseUntil: new Date(Date.now() + LEASE_MS) },
        { where: { id: runId, leaseToken: token, state: 'running' } },
      );
    return count > 0;
  }

  async cancel(runId: string) {
    const runs = this.app.db.getRepository(RUNS_COLLECTION);
    const run = await this.app.db.sequelize.transaction(
      { type: this.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
      async (transaction) => {
        const current = await runs.findOne({ filterByTk: runId, transaction, lock: true });
        if (!current || !['queued', 'running'].includes(current.get('state'))) return null;
        await current.update({ state: 'canceled', leaseToken: null, leaseUntil: null }, { transaction });
        await syncTerminal(this, current, EXECUTION_STATUS.CANCELED, null, transaction);
        return current;
      },
    );
    if (!run) return;
    this.active.get(String(run.get('jobId')))?.controller.abort();
    const executionId = run.get('executionId');
    const execution = (
      executionId
        ? await this.app.db.getRepository('executions').findOne({ filterByTk: executionId })
        : await this.app.db.getCollection('executions').model.findOne({
            where: { workflowId: run.get('workflowId'), 'context.data.id': String(run.id) },
            order: [['id', 'ASC']],
          })
    ) as ExecutionModel | null;
    if (execution) {
      const lock = await this.app.lockManager.tryAcquire(getExecutionLockKey(execution.id), 10_000);
      await lock.runExclusive(async () => {
        await execution.reload();
        if (execution.status === EXECUTION_STATUS.QUEUEING || execution.status === EXECUTION_STATUS.STARTED)
          await abortExecution(this.workflow, execution, { reason: EXECUTION_REASON.MANUAL_CANCEL });
      }, 60_000);
    }
  }

  async reconcile() {
    if (this.stopping || !this.workflow?.serving()) return;
    const pending: ID[] = [];
    const dispatches: Array<() => Promise<unknown>> = [];
    let lock;
    try {
      lock = await this.app.lockManager.tryAcquire(WORKFLOW_KEY + ':reconcile');
    } catch (error) {
      if (isLockAcquireError(error)) return;
      throw error;
    }
    await lock.runExclusive(async () => {
      const runs = await this.app.db.getRepository(RUNS_COLLECTION).find({
        filter: { state: { $in: ['queued', 'running'] }, ...(this.cursor ? { id: { $gt: this.cursor } } : {}) },
        sort: ['id'],
        limit: 100,
      });
      this.cursor = runs.length === 100 ? String(runs[runs.length - 1].id) : undefined;
      for (const run of runs) {
        if (this.stopping) break;
        const executionId = run.get('executionId');
        let execution = executionId
          ? ((await this.app.db.getRepository('executions').findOne({ filterByTk: executionId })) as ExecutionModel)
          : null;
        if (!execution) {
          // A collection event can be lost between committing the outbox and publishing it.
          execution = (await this.app.db.getCollection('executions').model.findOne({
            where: { workflowId: run.get('workflowId'), 'context.data.id': String(run.id) },
            order: [['id', 'ASC']],
          })) as ExecutionModel | null;
          if (!execution) {
            const age = Date.now() - new Date(run.get('createdAt')).getTime();
            if (age < 60_000) continue;
            const flow = (await this.app.db
              .getRepository('workflows')
              .findOne({ filterByTk: run.get('workflowId') })) as WorkflowModel;
            if (flow?.enabled)
              dispatches.push(() =>
                this.workflow.execute(
                  flow,
                  { data: { id: run.id } },
                  { force: true, eventKey: WORKFLOW_KEY + ':' + run.id },
                ),
              );
            continue;
          }
          await this.app.db
            .getCollection(RUNS_COLLECTION)
            .model.update(
              { executionId: execution.id },
              { where: { id: run.id, executionId: null, state: { [Op.in]: ['queued', 'running'] } } },
            );
          await run.reload();
          if (!['queued', 'running'].includes(run.get('state'))) continue;
          if (String(run.get('executionId')) !== String(execution.id)) continue;
        }
        await this.workflow.abortExecutionIfExpired(execution);
        await execution.reload();
        if (execution.status === EXECUTION_STATUS.QUEUEING) {
          dispatches.push(() => this.workflow.start(execution));
          continue;
        }
        if (execution.status !== EXECUTION_STATUS.STARTED) {
          await this.app.db.sequelize.transaction(
            { type: this.app.db.sequelize.getDialect() === 'sqlite' ? Transaction.TYPES.IMMEDIATE : undefined },
            async (transaction) => {
              const current = await this.app.db
                .getRepository(RUNS_COLLECTION)
                .findOne({ filterByTk: run.id, transaction, lock: true });
              if (!current || !['queued', 'running'].includes(current.get('state'))) return;
              await syncTerminal(this, current, execution.status, execution.output, transaction);
              await current.update(
                {
                  state:
                    execution.status === EXECUTION_STATUS.RESOLVED
                      ? 'completed'
                      : execution.status === EXECUTION_STATUS.CANCELED || execution.status === EXECUTION_STATUS.ABORTED
                        ? 'canceled'
                        : 'failed',
                  leaseToken: null,
                  leaseUntil: null,
                },
                { transaction },
              );
            },
          );
          this.active.get(String(run.get('jobId')))?.controller.abort();
          continue;
        }
        const jobs = (await this.app.db
          .getRepository('jobs')
          .find({ filter: { executionId: execution.id }, sort: ['id'] })) as JobModel[];
        for (const job of jobs) {
          const node = await this.app.db.getRepository('flow_nodes').findOne({ filterByTk: job.nodeId });
          if (!STAGES.some((stage) => stage.type === node?.get('type'))) continue;
          if (job.status === JOB_STATUS.PENDING) pending.push(job.id);
          else if (!jobs.some((downstream) => String(downstream.upstreamId) === String(job.id)))
            dispatches.push(() => this.workflow.resume(job));
        }
      }
    }, 60_000);
    for (const dispatch of dispatches) await dispatch();
    for (const jobId of pending) this.launch(jobId);
  }
}
