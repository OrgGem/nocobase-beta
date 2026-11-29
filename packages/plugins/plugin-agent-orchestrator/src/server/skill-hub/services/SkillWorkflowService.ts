// SPDX-License-Identifier: Apache-2.0

import type { Plugin } from '@nocobase/server';
import type { Model, Transaction } from '@nocobase/database';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  EXECUTION_REASON,
  abortExecution,
  getExecutionLockKey,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
  type ExecutionModel,
} from '@nocobase/plugin-workflow';
import { SkillExecutionTask } from '../tasks/SkillExecutionTask';
import type { FileManager } from '../../services/FileManager';
import type { SkillRepositoryService } from '../../services/SkillRepositoryService';
import { WorkflowSandboxRunner } from './WorkflowSandboxRunner';
import { APPROVAL_NODE, INSTALL_KEY, NS, object, SkillInstallService } from './SkillInstallService';

export const EXECUTE_KEY = 'skill-hub-execution';
export const SANDBOX_NODE = 'skill-hub-sandbox';
export const PREPARE_NODE = 'skill-hub-install-prepare';
export const PUBLISH_NODE = 'skill-hub-install-publish';
const terminal = ['succeeded', 'failed', 'timeout', 'canceled'];

class SkillInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly owner: SkillWorkflowService,
    private readonly kind: 'execute' | 'prepare' | 'publish',
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, previous: JobModel | null, processor: Processor) {
    if (this.kind === 'publish') {
      try {
        return { status: JOB_STATUS.RESOLVED, result: await this.owner.installations.publish(processor) };
      } catch (error) {
        return { status: JOB_STATUS.ERROR, result: { error: this.owner.message(error) } };
      }
    }
    // Managed workflows are asynchronous; do not accidentally run a long sandbox in a DB transaction.
    if (processor.isInstructionSync(node))
      return {
        status: JOB_STATUS.ERROR,
        result: { error: this.owner.message(new Error('Skill workflow must be asynchronous')) },
      };
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: previous?.id ?? null,
    });
    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }
    this.owner.background(abort.signal, async (signal) => {
      let result: Record<string, unknown>;
      let status: number;
      try {
        result =
          this.kind === 'execute'
            ? await this.owner.execute(processor, job.id, signal)
            : await this.owner.installations.prepare(processor, signal);
        status = this.kind === 'execute' && result.status !== 'succeeded' ? JOB_STATUS.ERROR : JOB_STATUS.RESOLVED;
      } catch (error) {
        status = JOB_STATUS.ERROR;
        result = { error: this.owner.message(error) };
      } finally {
        abort.dispose();
      }
      await this.owner.settle(job.id, status, result);
    });
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class SkillWorkflowService {
  readonly workflow: WorkflowPlugin;
  readonly installations: SkillInstallService;
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private readonly active = new Map<AbortController, Promise<void>>();
  private stopping = false;
  private cursor?: string | number;
  private installCursor?: string | number;
  private bindingInstalled = false;

  private readonly completedExecution = async (execution: Model, options: { transaction?: Transaction } = {}) => {
    if (![EXECUTE_KEY, INSTALL_KEY].includes(String(execution.get('key')))) return;
    const status = execution.get('status');
    if (typeof status !== 'number' || status === 0) return;
    await this.plugin.db.getModel('skillExecutions').update(
      {
        status:
          execution.get('reason') === EXECUTION_REASON.TIMEOUT
            ? 'timeout'
            : status === JOB_STATUS.ABORTED
              ? 'canceled'
              : 'failed',
        stderr: this.message(new Error('Skill workflow ended before a result was saved')),
      },
      {
        where: { workflowExecutionId: execution.get('id'), status: ['pending', 'running'] },
        transaction: options.transaction,
      },
    );
    for (const collection of ['skillExecutions', 'skillInstallRequests']) {
      await this.plugin.db.getModel(collection).update(
        { workflowCompletedAt: new Date() },
        {
          where: { workflowExecutionId: execution.get('id'), workflowCompletedAt: null },
          transaction: options.transaction,
        },
      );
    }
  };

  private readonly bindExecution = async (execution: Model, options: { transaction?: Transaction } = {}) => {
    const flow = await this.plugin.db
      .getRepository('workflows')
      .findOne({ filterByTk: execution.get('workflowId'), transaction: options.transaction });
    const collection =
      flow?.key === EXECUTE_KEY ? 'skillExecutions' : flow?.key === INSTALL_KEY ? 'skillInstallRequests' : null;
    if (!collection) return;
    const id = object(object(execution.get('context')).data).id;
    if (typeof id !== 'string' && typeof id !== 'number') throw new Error('Invalid Skill Hub workflow context');
    const [updated] = await this.plugin.db.getModel(collection).update(
      { workflowExecutionId: execution.get('id') },
      {
        where: { id, workflowId: flow.id, workflowExecutionId: null },
        transaction: options.transaction,
      },
    );
    if (updated !== 1) throw new Error('Skill request is already bound to a workflow execution');
  };

  constructor(
    private readonly plugin: Plugin,
    private readonly files: FileManager,
    private readonly packages: SkillRepositoryService,
    readonly sandbox: WorkflowSandboxRunner,
  ) {
    this.workflow = plugin.app.pm.get<WorkflowPlugin>('workflow');
    if (!this.workflow) throw new Error('Workflow is required for Skill Hub');
    this.installations = new SkillInstallService(plugin.app, files, packages, sandbox);
  }

  message(error: unknown) {
    const key = error instanceof Error ? error.message : 'Skill workflow failed';
    return String(this.plugin.app.i18n.t(key, { ns: NS }));
  }

  load() {
    this.workflow.registerInstruction(SANDBOX_NODE, new SkillInstruction(this.workflow, this, 'execute'));
    this.workflow.registerInstruction(PREPARE_NODE, new SkillInstruction(this.workflow, this, 'prepare'));
    this.workflow.registerInstruction(PUBLISH_NODE, new SkillInstruction(this.workflow, this, 'publish'));
  }

  async start() {
    this.stopping = false;
    if (!this.bindingInstalled) {
      this.plugin.db.on('executions.afterCreate', this.bindExecution);
      this.plugin.db.on('executions.afterUpdate', this.completedExecution);
      this.bindingInstalled = true;
    }
    await this.provision();
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling)
          this.reconciling = this.reconcile()
            .catch((error: unknown) => {
              this.plugin.app.logger.error('Skill workflow reconciliation failed', { error });
            })
            .finally(() => {
              this.reconciling = undefined;
            });
      }, 30_000);
      this.timer.unref();
    }
  }

  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of this.active.keys()) controller.abort();
    await Promise.allSettled([...this.active.values()]);
    await this.reconciling;
    this.plugin.db.off('executions.afterCreate', this.bindExecution);
    this.plugin.db.off('executions.afterUpdate', this.completedExecution);
    this.bindingInstalled = false;
  }

  background(signal: AbortSignal, work: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (this.stopping || signal.aborted) abort();
    const running = Promise.resolve()
      .then(() => work(controller.signal))
      .catch((error: unknown) => {
        this.plugin.app.logger.error('Skill workflow completion failed', { error });
      })
      .finally(() => {
        signal.removeEventListener('abort', abort);
        this.active.delete(controller);
      });
    this.active.set(controller, running);
  }

  async provision() {
    const lock = await this.plugin.app.lockManager.tryAcquire('skill-hub:provision', 30_000);
    await lock.runExclusive(async () => {
      if (!this.workflow.instructions.get('manual'))
        throw new Error(this.message(new Error('Workflow Manual is required for skill installation approval')));
      for (const [key, collection, title] of [
        [EXECUTE_KEY, 'skillExecutions', 'Skill Hub execution'],
        [INSTALL_KEY, 'skillInstallRequests', 'Skill installation approval'],
      ]) {
        const repo = this.plugin.db.getRepository('workflows');
        if (await repo.findOne({ filter: { key } })) continue;
        await this.plugin.db.sequelize.transaction(async (transaction) => {
          const flow = (await repo.create({
            values: {
              key,
              title: String(this.plugin.app.i18n.t(title, { ns: NS })),
              type: 'collection',
              sync: false,
              enabled: false,
              config: { collection, mode: 1, condition: { workflowKey: { $eq: key } } },
              options: { timeout: key === EXECUTE_KEY ? 15 * 60_000 : 7 * 24 * 60 * 60_000 },
            },
            transaction,
          })) as WorkflowModel;
          if (key === EXECUTE_KEY) {
            await flow.createNode(
              {
                type: SANDBOX_NODE,
                title: String(this.plugin.app.i18n.t('Run skill in sandbox', { ns: NS })),
                config: {},
              },
              { transaction },
            );
          } else {
            const prepare = await flow.createNode(
              {
                key: 'skill_install_prepare',
                type: PREPARE_NODE,
                title: String(this.plugin.app.i18n.t('Validate generated skill', { ns: NS })),
                config: {},
              },
              { transaction },
            );
            const approval = await flow.createNode(
              {
                key: APPROVAL_NODE,
                type: 'manual',
                upstreamId: prepare.id,
                title: String(this.plugin.app.i18n.t('Approve skill installation', { ns: NS })),
                config: {
                  mode: 0,
                  assignees: ['{{$jobsMapByNodeKey.skill_install_prepare.approverIds}}'],
                  forms: {
                    install: {
                      type: 'custom',
                      actions: [
                        { key: 'approve', status: 1 },
                        { key: 'reject', status: -5 },
                      ],
                    },
                  },
                },
              },
              { transaction },
            );
            await prepare.update({ downstreamId: approval.id }, { transaction });
            const publish = await flow.createNode(
              {
                type: PUBLISH_NODE,
                upstreamId: approval.id,
                title: String(this.plugin.app.i18n.t('Install approved skill', { ns: NS })),
                config: {},
              },
              { transaction },
            );
            await approval.update({ downstreamId: publish.id }, { transaction });
          }
          await flow.update({ enabled: true }, { transaction });
        });
      }
    }, 60_000);
  }

  async executionValues() {
    if (this.stopping) throw new Error(this.message(new Error('Skill workflow is unavailable')));
    const workflow = await this.plugin.db
      .getRepository('workflows')
      .findOne({ filter: { key: EXECUTE_KEY, current: true, enabled: true } });
    if (!workflow) throw new Error(this.message(new Error('Skill workflow is unavailable')));
    return { workflowKey: EXECUTE_KEY, workflowId: workflow.id };
  }

  async execute(processor: Processor, jobId: string | number, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = object(object(processor.execution.context).data).id;
    if (typeof id !== 'string' && typeof id !== 'number') throw new Error('Invalid skill execution request');
    const repo = this.plugin.db.getRepository('skillExecutions');
    const execution = await this.plugin.db.sequelize.transaction(async (transaction) => {
      const row = await repo.findOne({
        filterByTk: id,
        appends: ['skill'],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (
        !row ||
        String(row.workflowId) !== String(processor.execution.workflowId) ||
        (row.workflowExecutionId && String(row.workflowExecutionId) !== String(processor.execution.id))
      )
        throw new Error('Skill execution belongs to another workflow');
      if (terminal.includes(row.status)) return row;
      if (row.status !== 'pending') throw new Error('Skill execution is already running');
      await row.update(
        {
          status: 'running',
          workflowExecutionId: processor.execution.id,
          workflowJobId: jobId,
          workerId: `workflow:${jobId}`,
          startedAt: new Date(),
          heartbeatAt: new Date(),
        },
        { transaction },
      );
      return row;
    });
    if (execution.status === 'running') {
      const task = new SkillExecutionTask(
        execution,
        this.sandbox,
        this.files,
        this.packages,
        this.plugin.app,
        (execId) => this.installations.request(execId),
      );
      await task.run(signal);
    }
    const result = await repo.findOne({ filterByTk: id });
    return { execId: String(id), status: String(result?.status ?? 'failed') };
  }

  async settle(jobId: string | number, status: number, result: Record<string, unknown>) {
    const initial = (await this.plugin.db.getRepository('jobs').findOne({ filterByTk: jobId })) as JobModel | null;
    if (!initial) return;
    const lock = await this.plugin.app.lockManager.tryAcquire(getExecutionLockKey(initial.executionId), 10_000);
    await lock.runExclusive(async () => {
      const job = (await this.plugin.db.getRepository('jobs').findOne({ filterByTk: jobId })) as JobModel | null;
      if (!job) return;
      const execution = await job.getExecution();
      if ((await this.workflow.abortExecutionIfExpired(execution)) || execution.status !== 0) return;
      if (job.status === JOB_STATUS.PENDING) await job.update({ status, result });
      if (job.status < 0 && job.status !== status) return;
      if (!this.stopping) await this.workflow.resume(job);
    }, 60_000);
  }

  async cancel(execId: string, status: 'canceled' | 'timeout' = 'canceled') {
    const repo = this.plugin.db.getRepository('skillExecutions');
    await repo.update({ filter: { id: execId, status: { $in: ['pending', 'running'] } }, values: { status } });
    await this.plugin.app.pubSubManager.publish(`skill-hub.abort.${execId}`, { reason: status });
    const row = await repo.findOne({ filterByTk: execId });
    if (row?.workflowExecutionId) await this.abort(row.workflowExecutionId);
  }

  private async abort(id: string | number) {
    const lock = await this.plugin.app.lockManager.tryAcquire(getExecutionLockKey(id));
    await lock.runExclusive(async () => {
      const execution = (await this.plugin.db
        .getRepository('executions')
        .findOne({ filterByTk: id })) as ExecutionModel | null;
      if (execution) await abortExecution(this.workflow, execution, { reason: EXECUTION_REASON.MANUAL_CANCEL });
    }, 60_000);
  }

  async reconcile() {
    if (this.stopping || !this.workflow.serving()) return;
    let lock: Awaited<ReturnType<typeof this.plugin.app.lockManager.tryAcquire>>;
    try {
      lock = await this.plugin.app.lockManager.tryAcquire('skill-hub:workflow-reconcile');
    } catch (error) {
      if (error instanceof Error && error.constructor.name === 'LockAcquireError') return;
      throw error;
    }
    await lock.runExclusive(async () => {
      // Compatibility statuses are projections, not a second task queue. Never re-run code with an unknown outcome.
      const rows = await this.plugin.db.getRepository('skillExecutions').find({
        filter: {
          workflowKey: EXECUTE_KEY,
          workflowCompletedAt: null,
          ...(this.cursor == null ? {} : { id: { $gt: this.cursor } }),
        },
        sort: ['id'],
        limit: 100,
      });
      this.cursor = rows.length === 100 ? rows[rows.length - 1].id : undefined;
      for (const row of rows) await this.reconcileExecution(row);
      const requests = await this.plugin.db.getRepository('skillInstallRequests').find({
        filter: {
          workflowCompletedAt: null,
          ...(this.installCursor == null ? {} : { id: { $gt: this.installCursor } }),
        },
        sort: ['id'],
        limit: 100,
      });
      this.installCursor = requests.length === 100 ? requests[requests.length - 1].id : undefined;
      for (const request of requests) await this.reconcileInstallation(request);
    }, 60_000);
  }

  private async repairDispatch(row: Model, collection: string) {
    const flow = (await this.plugin.db
      .getRepository('workflows')
      .findOne({ filterByTk: row.get('workflowId') })) as WorkflowModel;
    if (!flow?.enabled) return;
    // executions.afterCreate binds the outbox row in the same transaction and rejects duplicate dispatches.
    await this.workflow.execute(
      flow,
      { data: row.get('id') },
      { force: true, eventKey: `skill-hub:${collection}:${row.get('id')}` },
    );
  }

  private async reconcileExecution(row: Model) {
    const id = String(row.get('id'));
    const status = String(row.get('status'));
    if (!row.get('workflowExecutionId')) {
      if (status === 'pending' && Date.now() - new Date(String(row.get('createdAt'))).getTime() > 60_000)
        await this.repairDispatch(row, 'skillExecutions');
      return;
    }
    const execution = (await this.plugin.db
      .getRepository('executions')
      .findOne({ filterByTk: row.get('workflowExecutionId') })) as ExecutionModel | null;
    if (!execution) return;
    if (execution.status == null) {
      await this.workflow.start(execution);
      return;
    }
    if (await this.workflow.abortExecutionIfExpired(execution)) {
      if (!terminal.includes(status)) await row.update({ status: 'timeout' });
      return;
    }
    if (execution.status !== 0) {
      if (!terminal.includes(status))
        await row.update({ status: execution.status === JOB_STATUS.ABORTED ? 'canceled' : 'failed' });
      await row.update({ workflowCompletedAt: new Date() });
      return;
    }
    if (['timeout', 'canceled'].includes(status)) {
      await this.abort(execution.id);
      return;
    }
    if (status === 'running' && Date.now() - new Date(String(row.get('heartbeatAt'))).getTime() > 120_000) {
      await row.update({
        status: 'failed',
        stderr: this.message(new Error('Skill worker stopped; retry the skill to create a new execution')),
      });
    }
    if (row.get('workflowJobId') && terminal.includes(String(row.get('status')))) {
      await this.settle(
        row.get('workflowJobId') as string | number,
        row.get('status') === 'succeeded' ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR,
        { execId: id, status: row.get('status') },
      );
    }
  }

  private async reconcileInstallation(row: Model) {
    if (!row.get('workflowExecutionId')) {
      if (Date.now() - new Date(String(row.get('createdAt'))).getTime() > 60_000)
        await this.repairDispatch(row, 'skillInstallRequests');
      return;
    }
    const execution = (await this.plugin.db
      .getRepository('executions')
      .findOne({ filterByTk: row.get('workflowExecutionId') })) as ExecutionModel | null;
    if (!execution) return;
    if (execution.status == null) {
      await this.workflow.start(execution);
      return;
    }
    if ((await this.workflow.abortExecutionIfExpired(execution)) || execution.status !== 0) {
      await row.update({ workflowCompletedAt: new Date() });
      return;
    }
    const job = (await this.plugin.db
      .getRepository('jobs')
      .findOne({ filter: { executionId: execution.id }, sort: ['-id'] })) as JobModel | null;
    if (!job) return;
    const node = await this.plugin.db.getRepository('flow_nodes').findOne({ filterByTk: job.nodeId });
    if (
      node?.type === PREPARE_NODE &&
      job.status === JOB_STATUS.PENDING &&
      Date.now() - new Date(job.createdAt).getTime() > 120_000
    ) {
      await this.settle(job.id, JOB_STATUS.ERROR, {
        error: this.message(new Error('Skill validation worker stopped; retry the installation workflow')),
      });
    } else if (job.status !== JOB_STATUS.PENDING && node?.type === PREPARE_NODE) {
      await this.settle(job.id, job.status, object(job.result));
    }
  }
}
