// SPDX-License-Identifier: Apache-2.0

import type { Plugin } from '@nocobase/server';
import type { Model, Transaction } from '@nocobase/database';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  EXECUTION_REASON,
  abortExecution,
  getExecutionLockKey,
  type ExecutionModel,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { LoopPatternService } from './LoopPatternService';
import { LoopRunAccessError, LoopRunRepository, policyApproverIds, type LoopRunRecord } from './LoopRunRepository';
import { LoopRunStateMachine } from './LoopRunStateMachine';
import { LoopTriggerService } from './LoopTriggerService';
import { employeeHarnessResolver, worktreeCapability } from '../utils/loop-pattern-context';
import { asObject } from '../utils/ctx-utils';
import { read } from '../utils/record-utils';

export const LOOP_GATE_WORKFLOW_KEY = 'agent-loop-human-gate';
export const LOOP_GATE_PREPARE_NODE = 'agent-loop-gate-prepare';
export const LOOP_GATE_APPLY_NODE = 'agent-loop-gate-apply';
export const LOOP_GATE_MANUAL_KEY = 'agent_loop_gate_manual';
export const LOOP_ENQUEUE_NODE = 'agent-loop-enqueue';
export const LOOP_TASK_TYPE = 'agent-loop-approval';
export const NS = 'plugin-agent-orchestrator';

export type GateKind = 'action_approval' | 'human_review';

function toPlainRecord(value: Model | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!value) return {};
  return typeof (value as Model).toJSON === 'function'
    ? ((value as Model).toJSON() as Record<string, unknown>)
    : (value as Record<string, unknown>);
}

function positiveInt(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isLockAcquireError(error: unknown): boolean {
  return error instanceof Error && error.constructor.name === 'LockAcquireError';
}

class LoopGateInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly owner: LoopWorkflowService,
    private readonly stage: 'prepare' | 'apply',
  ) {
    super(workflow);
  }

  async run(_node: FlowNodeModel, _prevJob: JobModel | null, processor: Processor) {
    try {
      if (this.stage === 'prepare') {
        const prepared = await this.owner.prepareGate(processor);
        if (prepared.canceled) {
          return { status: JOB_STATUS.CANCELED, result: prepared };
        }
        return { status: JOB_STATUS.RESOLVED, result: prepared };
      }
      const applied = await this.owner.applyManualDecision(processor.execution.id);
      return { status: JOB_STATUS.RESOLVED, result: applied };
    } catch (error) {
      return { status: JOB_STATUS.ERROR, result: { error: this.owner.message(error) } };
    }
  }
}

class LoopEnqueueInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly owner: LoopWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _prevJob: JobModel | null, processor: Processor) {
    try {
      const parsedConfig = asObject(processor.getParsedValue(node.config ?? {}, node.id));
      const result = await this.owner.enqueueFromWorkflow({
        nodeId: node.id,
        execution: processor.execution,
        config: parsedConfig,
      });
      return { status: JOB_STATUS.RESOLVED, result };
    } catch (error) {
      return { status: JOB_STATUS.ERROR, result: { error: this.owner.message(error) } };
    }
  }
}

export class LoopWorkflowService {
  readonly workflow: WorkflowPlugin;
  private readonly repository: LoopRunRepository;
  private readonly stateMachine: LoopRunStateMachine;
  private readonly patterns: LoopPatternService;
  private readonly triggers: LoopTriggerService;
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private readonly backgroundTasks = new Set<Promise<void>>();
  private stopping = false;
  private hooksInstalled = false;
  private gateCursor?: number;

  constructor(private readonly plugin: Plugin) {
    const workflow = plugin.app.pm.get<WorkflowPlugin>('workflow');
    if (!workflow) throw new Error('Workflow plugin is required for LoopWorkflowService');
    this.workflow = workflow;
    this.repository = new LoopRunRepository(plugin.db);
    this.stateMachine = new LoopRunStateMachine(plugin.db);
    this.patterns = new LoopPatternService(plugin.db, employeeHarnessResolver(plugin), async () =>
      worktreeCapability(plugin),
    );
    this.triggers = new LoopTriggerService(plugin.db, this.patterns, plugin.app.log);
  }

  message(error: unknown): string {
    const raw = error instanceof Error ? error.message : 'Agent loop workflow failed';
    return String(this.plugin.app.i18n.t(raw, { ns: NS }));
  }

  load() {
    this.workflow.registerInstruction(LOOP_GATE_PREPARE_NODE, new LoopGateInstruction(this.workflow, this, 'prepare'));
    this.workflow.registerInstruction(LOOP_GATE_APPLY_NODE, new LoopGateInstruction(this.workflow, this, 'apply'));
    this.workflow.registerInstruction(LOOP_ENQUEUE_NODE, new LoopEnqueueInstruction(this.workflow, this));
  }

  async start() {
    this.stopping = false;
    if (!this.hooksInstalled) {
      this.plugin.db.on('executions.afterCreate', this.onExecutionCreated);
      this.plugin.db.on('executions.afterUpdate', this.onExecutionUpdated);
      this.plugin.db.on('agentLoopRuns.afterCreate', this.onRunSaved);
      this.plugin.db.on('agentLoopRuns.afterUpdate', this.onRunSaved);
      this.plugin.db.on('agentLoopActionApprovals.afterCreate', this.onApprovalSaved);
      this.plugin.db.on('agentLoopActionApprovals.afterUpdate', this.onApprovalSaved);
      this.hooksInstalled = true;
    }
    await this.provision();
    this.trackBackground(this.reconcile());
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error: unknown) => {
              this.plugin.app.logger.error('[AgentOrchestrator] Loop workflow reconciliation failed.', { error });
            })
            .finally(() => {
              this.reconciling = undefined;
            });
        }
      }, 30_000);
      this.timer.unref();
    }
  }

  async stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.hooksInstalled) {
      this.plugin.db.off('executions.afterCreate', this.onExecutionCreated);
      this.plugin.db.off('executions.afterUpdate', this.onExecutionUpdated);
      this.plugin.db.off('agentLoopRuns.afterCreate', this.onRunSaved);
      this.plugin.db.off('agentLoopRuns.afterUpdate', this.onRunSaved);
      this.plugin.db.off('agentLoopActionApprovals.afterCreate', this.onApprovalSaved);
      this.plugin.db.off('agentLoopActionApprovals.afterUpdate', this.onApprovalSaved);
      this.hooksInstalled = false;
    }
    await this.reconciling;
    await Promise.allSettled([...this.backgroundTasks]);
  }

  private trackBackground(promise: Promise<unknown>) {
    const tracked = promise
      .then(() => undefined)
      .catch((error: unknown) => {
        this.plugin.app.logger.warn(
          '[AgentOrchestrator] Background loop workflow sync failed; reconciler will retry.',
          {
            error,
          },
        );
      })
      .finally(() => {
        this.backgroundTasks.delete(tracked);
      });
    this.backgroundTasks.add(tracked);
  }

  private scheduleAfterCommit(options: { transaction?: Transaction } | undefined, operation: () => Promise<void>) {
    if (this.stopping) return;
    if (options?.transaction) {
      options.transaction.afterCommit(() => {
        if (!this.stopping) this.trackBackground(operation());
      });
      return;
    }
    this.trackBackground(operation());
  }

  private readonly onExecutionCreated = async (execution: Model, options: { transaction?: Transaction } = {}) => {
    const flow = await this.plugin.db
      .getRepository('workflows')
      .findOne({ filterByTk: execution.get('workflowId'), transaction: options.transaction });
    if (flow?.key !== LOOP_GATE_WORKFLOW_KEY) return;
    const gateId = positiveInt(asObject(asObject(execution.get('context')).data).id);
    if (!gateId) throw new Error('Invalid Agent Loop gate workflow context');
    const [updated] = await this.plugin.db.getModel('agentLoopHumanGates').update(
      { workflowId: flow.id, workflowExecutionId: execution.get('id') },
      {
        where: { id: gateId, workflowKey: LOOP_GATE_WORKFLOW_KEY, workflowExecutionId: null },
        transaction: options.transaction,
      },
    );
    if (updated !== 1) throw new Error('Agent Loop gate is already bound to a workflow execution');
  };

  private readonly onExecutionUpdated = async (execution: Model, options: { transaction?: Transaction } = {}) => {
    if (String(execution.get('key')) !== LOOP_GATE_WORKFLOW_KEY) return;
    const status = execution.get('status');
    if (typeof status !== 'number' || status === 0) return;
    const executionId = positiveInt(execution.get('id'));
    if (!executionId) return;

    // A manual-node rejection (-5) skips downstream nodes; keep workflowCompletedAt null until
    // settleRejectedExecution persists the domain decision so reconcile() recovers from crashes.
    if (status === JOB_STATUS.REJECTED) {
      this.scheduleAfterCommit(options, async () => {
        await this.settleRejectedExecution(executionId);
      });
      return;
    }

    await this.plugin.db.getModel('agentLoopHumanGates').update(
      { workflowCompletedAt: new Date() },
      {
        where: { workflowExecutionId: executionId, workflowCompletedAt: null },
        transaction: options.transaction,
      },
    );
  };

  private readonly onRunSaved = async (model: Model, options: { transaction?: Transaction } = {}) => {
    const runId = positiveInt(read(model, 'id'));
    if (!runId) return;
    this.scheduleAfterCommit(options, async () => {
      await this.syncRunGates(runId);
    });
  };

  private readonly onApprovalSaved = async (model: Model, options: { transaction?: Transaction } = {}) => {
    const runId = positiveInt(read(model, 'runId'));
    if (!runId) return;
    this.scheduleAfterCommit(options, async () => {
      await this.syncRunGates(runId);
    });
  };

  async provision() {
    if (!this.workflow.instructions.get('manual')) {
      this.plugin.app.logger.warn(
        '[AgentOrchestrator] Workflow Manual plugin is not registered; skipping human gate workflow provisioning.',
      );
      return;
    }
    const lock = await this.plugin.app.lockManager.tryAcquire('agent-loop:workflow-provision', 30_000);
    await lock.runExclusive(async () => {
      const repo = this.plugin.db.getRepository('workflows');
      if (await repo.findOne({ filter: { key: LOOP_GATE_WORKFLOW_KEY } })) return;
      await this.plugin.db.sequelize.transaction(async (transaction) => {
        const flow = (await repo.create({
          values: {
            key: LOOP_GATE_WORKFLOW_KEY,
            title: String(this.plugin.app.i18n.t('Agent loop approval', { ns: NS })),
            type: 'collection',
            sync: false,
            enabled: false,
            config: {
              collection: 'agentLoopHumanGates',
              mode: 1,
              condition: { workflowKey: { $eq: LOOP_GATE_WORKFLOW_KEY } },
            },
            options: { timeout: 7 * 24 * 60 * 60_000 },
          },
          transaction,
        })) as WorkflowModel;

        const prepare = await flow.createNode(
          {
            key: 'agent_loop_gate_prepare',
            type: LOOP_GATE_PREPARE_NODE,
            title: String(this.plugin.app.i18n.t('Prepare agent loop review', { ns: NS })),
            config: {},
          },
          { transaction },
        );

        const approval = await flow.createNode(
          {
            key: LOOP_GATE_MANUAL_KEY,
            type: 'manual',
            upstreamId: prepare.id,
            title: String(this.plugin.app.i18n.t('Review agent loop step', { ns: NS })),
            config: {
              mode: 0,
              title: '{{$jobsMapByNodeKey.agent_loop_gate_prepare.title}}',
              assignees: ['{{$jobsMapByNodeKey.agent_loop_gate_prepare.assigneeIds}}'],
              forms: {
                gate: {
                  type: 'custom',
                  actions: [
                    { key: 'approve', status: 1 },
                    { key: 'accept', status: 1 },
                    { key: 'retry', status: 1 },
                    { key: 'reject', status: -5 },
                  ],
                },
              },
            },
          },
          { transaction },
        );
        await prepare.update({ downstreamId: approval.id }, { transaction });

        const apply = await flow.createNode(
          {
            key: 'agent_loop_gate_apply',
            type: LOOP_GATE_APPLY_NODE,
            upstreamId: approval.id,
            title: String(this.plugin.app.i18n.t('Apply agent loop decision', { ns: NS })),
            config: {},
          },
          { transaction },
        );
        await approval.update({ downstreamId: apply.id }, { transaction });
        await flow.update({ enabled: true }, { transaction });
      });
    }, 60_000);
  }

  async resolveAssignees(run: LoopRunRecord, approval?: Record<string, unknown> | null): Promise<number[]> {
    const primary = [
      ...policyApproverIds(run),
      ...(approval ? [positiveInt(approval.assignedToId)] : []),
      positiveInt(run.userId),
    ].filter((id): id is number => id !== null);
    const uniquePrimary = [...new Set(primary)];

    if (uniquePrimary.length > 0) {
      const existingUsers = await this.plugin.db.getRepository('users').find({
        filter: { id: uniquePrimary },
        fields: ['id'],
      });
      const validIds = existingUsers
        .map((user: Model) => positiveInt(read(user, 'id')))
        .filter((id: number | null): id is number => id !== null);
      if (validIds.length > 0) return validIds;
    }

    const adminRoles = await this.plugin.db.getRepository('rolesUsers').find({
      filter: { roleName: { $in: ['root', 'admin'] } },
    });
    const parsedAdminIds: number[] = adminRoles
      .map((role: Model) => positiveInt(read(role, 'userId')))
      .filter((id: number | null): id is number => id !== null);
    return Array.from(new Set(parsedAdminIds));
  }

  private buildGateTitle(kind: GateKind, run: LoopRunRecord, approval?: Record<string, unknown> | null): string {
    const runId = String(run.id ?? '');
    if (kind === 'action_approval' && approval) {
      const toolName = String(approval.toolName || 'tool');
      return String(
        this.plugin.app.i18n.t('Run #{{runId}}: approve {{toolName}}', {
          ns: NS,
          runId,
          toolName,
        }),
      );
    }
    return String(
      this.plugin.app.i18n.t('Run #{{runId}}: human review required', {
        ns: NS,
        runId,
      }),
    );
  }

  async syncRunGates(runId: number) {
    if (this.stopping) return;
    const lock = await this.plugin.app.lockManager.tryAcquire(`agent-loop:gate-sync:${runId}`, 15_000);
    await lock.runExclusive(async () => {
      const gatesRepo = this.plugin.db.getRepository('agentLoopHumanGates');
      const runRecord = await this.plugin.db.getRepository('agentLoopRuns').findOne({ filterByTk: runId });
      const run = toPlainRecord(runRecord);
      if (!runRecord || run.runtimeVersion !== 'control-plane-v2') {
        const orphanGates = await gatesRepo.find({ filter: { runId, workflowCompletedAt: null } });
        for (const gateModel of orphanGates) {
          const gate = toPlainRecord(gateModel);
          if (!gate.settledDecision) {
            await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
            const executionId = positiveInt(gate.workflowExecutionId);
            if (executionId) await this.abortExecutionById(executionId, EXECUTION_REASON.MANUAL_CANCEL);
          }
        }
        return;
      }

      const workflow = await this.plugin.db.getRepository('workflows').findOne({
        filter: { key: LOOP_GATE_WORKFLOW_KEY, current: true, enabled: true },
      });
      const approvalsRepo = this.plugin.db.getRepository('agentLoopActionApprovals');

      const status = String(run.status || '');
      const approvals = await approvalsRepo.find({ filter: { runId } });
      const approvalsById = new Map<number, Record<string, unknown>>();
      for (const item of approvals) {
        const plainItem = toPlainRecord(item);
        const id = positiveInt(plainItem.id);
        if (id) approvalsById.set(id, plainItem);
      }

      if (workflow && (status === 'waiting_approval' || status === 'paused')) {
        for (const [approvalId, approval] of approvalsById.entries()) {
          if (approval.status !== 'pending') continue;
          const expiresAt = approval.expiresAt ? new Date(String(approval.expiresAt)) : null;
          if (expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= Date.now()) continue;
          const gateKey = `action:${approvalId}`;
          const existing = await gatesRepo.findOne({ filter: { gateKey } });
          if (existing) continue;
          const assigneeIds = await this.resolveAssignees(run, approval);
          if (!assigneeIds.length) continue;
          await gatesRepo.create({
            values: {
              gateKey,
              kind: 'action_approval',
              runId,
              approvalId,
              workflowKey: LOOP_GATE_WORKFLOW_KEY,
              workflowId: workflow.id,
              assigneeIds,
              title: this.buildGateTitle('action_approval', run, approval),
              createdAt: new Date(),
            },
          });
        }
      }

      if (workflow && status === 'waiting_human') {
        const openHumanGate = await gatesRepo.findOne({
          filter: { runId, kind: 'human_review', settledDecision: null, workflowCompletedAt: null },
        });
        if (!openHumanGate) {
          const assigneeIds = await this.resolveAssignees(run, null);
          if (assigneeIds.length > 0) {
            const existingCount = await gatesRepo.count({ filter: { runId, kind: 'human_review' } });
            const gateKey = `human:${runId}:${existingCount + 1}`;
            await gatesRepo.create({
              values: {
                gateKey,
                kind: 'human_review',
                runId,
                approvalId: null,
                workflowKey: LOOP_GATE_WORKFLOW_KEY,
                workflowId: workflow.id,
                assigneeIds,
                title: this.buildGateTitle('human_review', run, null),
                createdAt: new Date(),
              },
            });
          }
        }
      }

      const openGates = await gatesRepo.find({
        filter: { runId, workflowCompletedAt: null },
      });
      for (const gateModel of openGates) {
        const gate = toPlainRecord(gateModel);
        if (gate.settledDecision) continue;
        const kind = String(gate.kind) as GateKind;
        let stale = false;
        let reason: (typeof EXECUTION_REASON)[keyof typeof EXECUTION_REASON] = EXECUTION_REASON.MANUAL_CANCEL;

        if (kind === 'action_approval') {
          const approvalId = positiveInt(gate.approvalId);
          const approval = approvalId ? approvalsById.get(approvalId) : undefined;
          if (!approval || approval.status !== 'pending' || (status !== 'waiting_approval' && status !== 'paused')) {
            stale = true;
            if (approval?.status === 'expired') reason = EXECUTION_REASON.TIMEOUT;
          }
        } else if (kind === 'human_review' && status !== 'waiting_human') {
          stale = true;
        }

        if (stale) {
          await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
          const executionId = positiveInt(gate.workflowExecutionId);
          if (executionId) await this.abortExecutionById(executionId, reason);
        }
      }
    }, 60_000);
  }

  async prepareGate(processor: Processor) {
    const gateId = positiveInt(asObject(asObject(processor.execution.context).data).id);
    if (!gateId) throw new Error('Invalid Agent Loop gate request');
    const gateModel = await this.plugin.db.getRepository('agentLoopHumanGates').findOne({ filterByTk: gateId });
    if (!gateModel) throw new Error('Agent Loop gate request was not found');
    const gate = toPlainRecord(gateModel);
    if (
      String(gate.workflowKey) !== LOOP_GATE_WORKFLOW_KEY ||
      (gate.workflowExecutionId && String(gate.workflowExecutionId) !== String(processor.execution.id))
    ) {
      throw new Error('Agent Loop gate belongs to another workflow execution');
    }
    if (!gate.workflowExecutionId || String(gate.workflowId) !== String(processor.execution.workflowId)) {
      await gateModel.update({
        workflowId: processor.execution.workflowId,
        workflowExecutionId: processor.execution.id,
      });
    }

    const runId = positiveInt(gate.runId);
    if (!runId) throw new Error('Invalid Agent Loop run identifier');
    const runRecord = await this.plugin.db.getRepository('agentLoopRuns').findOne({ filterByTk: runId });
    const run = toPlainRecord(runRecord);
    if (!runRecord || run.runtimeVersion !== 'control-plane-v2') {
      await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
      return { canceled: true, gateId };
    }

    const kind = String(gate.kind) as GateKind;
    let approval: Record<string, unknown> | null = null;
    if (kind === 'action_approval') {
      const approvalId = positiveInt(gate.approvalId);
      const approvalRecord = approvalId
        ? await this.plugin.db.getRepository('agentLoopActionApprovals').findOne({ filterByTk: approvalId })
        : null;
      approval = toPlainRecord(approvalRecord);
      const expiresAt = approval.expiresAt ? new Date(String(approval.expiresAt)) : null;
      const expired = Boolean(expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= Date.now());
      if (
        !approvalRecord ||
        approval.status !== 'pending' ||
        expired ||
        (run.status !== 'waiting_approval' && run.status !== 'paused')
      ) {
        await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
        return { canceled: true, gateId };
      }
    } else if (run.status !== 'waiting_human') {
      await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
      return { canceled: true, gateId };
    }

    const assigneeIds = await this.resolveAssignees(run, approval);
    if (!assigneeIds.length) {
      throw new Error('No assignee is available to review this agent loop run');
    }
    const title = this.buildGateTitle(kind, run, approval);
    await gateModel.update({ assigneeIds, title });
    return {
      canceled: false,
      gateId,
      kind,
      runId,
      approvalId: positiveInt(gate.approvalId),
      assigneeIds,
      title,
    };
  }

  async applyManualDecision(executionId: string | number) {
    const execId = positiveInt(executionId);
    if (!execId) throw new Error('Invalid workflow execution identifier');
    const gateModel = await this.plugin.db.getRepository('agentLoopHumanGates').findOne({
      filter: { workflowExecutionId: execId },
    });
    if (!gateModel) return { applied: false };
    const gateId = positiveInt(read(gateModel, 'id'));
    if (!gateId) return { applied: false };

    const lock = await this.plugin.app.lockManager.tryAcquire(`agent-loop:gate-apply:${gateId}`, 15_000);
    return lock.runExclusive(async () => {
      const freshGate = await this.plugin.db.getRepository('agentLoopHumanGates').findOne({ filterByTk: gateId });
      if (!freshGate) return { applied: false };
      const gate = toPlainRecord(freshGate);
      if (gate.settledDecision) {
        if (!gate.workflowCompletedAt) {
          await freshGate.update({ workflowCompletedAt: new Date() });
        }
        return { applied: true, decision: gate.settledDecision, gateId };
      }

      const gateWorkflowId = positiveInt(gate.workflowId);
      const tasks = await this.plugin.db.getRepository('workflowManualTasks').find({
        filter: {
          executionId: execId,
          ...(gateWorkflowId ? { workflowId: gateWorkflowId } : {}),
          status: { $in: [JOB_STATUS.RESOLVED, JOB_STATUS.REJECTED] },
        },
        sort: ['-updatedAt', '-id'],
      });

      let chosenTask: Record<string, unknown> | null = null;
      for (const taskModel of tasks) {
        const task = toPlainRecord(taskModel);
        const nodeId = positiveInt(task.nodeId);
        if (!nodeId) continue;
        const node = await this.plugin.db.getRepository('flow_nodes').findOne({ filterByTk: nodeId });
        if (node?.key === LOOP_GATE_MANUAL_KEY && node.type === 'manual') {
          chosenTask = task;
          break;
        }
      }
      if (!chosenTask) return { applied: false };

      const userId = positiveInt(chosenTask.userId);
      if (!userId) throw new Error('Manual task has no valid reviewer');
      const adminRole = await this.plugin.db.getRepository('rolesUsers').findOne({
        filter: { userId, roleName: { $in: ['root', 'admin'] } },
      });
      const isAdmin = Boolean(adminRole);

      const taskResult = asObject(chosenTask.result);
      const decisionKey = String(taskResult._ || '');
      const formPayload = asObject(taskResult.gate);
      const note = typeof formPayload.note === 'string' ? formPayload.note.trim() : '';
      const kind = String(gate.kind) as GateKind;
      const runId = positiveInt(gate.runId);
      if (!runId) throw new Error('Agent Loop gate has no valid runId');

      if (kind === 'action_approval') {
        const approvalId = positiveInt(gate.approvalId);
        if (!approvalId) throw new Error('Action approval gate has no approvalId');
        const decision = decisionKey === 'approve' ? 'approved' : decisionKey === 'reject' ? 'rejected' : null;
        if (!decision) throw new Error('Unsupported action approval decision');
        const editedInput =
          decision === 'approved' && formPayload.editedInput !== undefined
            ? Array.isArray(formPayload.editedInput)
              ? formPayload.editedInput
              : asObject(formPayload.editedInput)
            : undefined;
        await this.repository.decideApproval({
          approvalId,
          userId,
          isAdmin,
          decision,
          note,
          editedInput,
        });
      } else {
        await this.repository.requireAccessibleHumanReview(runId, userId, isAdmin);
        if (decisionKey === 'accept') {
          await this.stateMachine.transition({
            runId,
            to: 'succeeded',
            actorType: 'human',
            actorIdentity: String(userId),
            eventType: 'run_result_accepted',
            humanAccepted: true,
            values: {
              approvedById: userId,
              approvedAt: new Date(),
              ...(note ? { summary: note } : {}),
            },
          });
        } else if (decisionKey === 'retry') {
          await this.stateMachine.transition({
            runId,
            to: 'queued',
            actorType: 'human',
            actorIdentity: String(userId),
            eventType: 'run_retried',
            values: {
              blockedReason: null,
              escalationReason: null,
              resumeContext: null,
              approvalStatus: null,
            },
          });
        } else if (decisionKey === 'reject') {
          const reason = note || 'Rejected during human review.';
          await this.stateMachine.transition({
            runId,
            to: 'failed',
            actorType: 'human',
            actorIdentity: String(userId),
            eventType: 'run_result_rejected',
            values: {
              rejectionReason: reason,
              summary: reason,
            },
          });
        } else {
          throw new Error('Unsupported human review decision');
        }
      }

      await freshGate.update({
        settledDecision: decisionKey,
        settledById: userId,
        workflowCompletedAt: new Date(),
      });
      return { applied: true, decision: decisionKey, gateId };
    }, 60_000);
  }

  async enqueueFromWorkflow(input: {
    nodeId: number | string;
    execution: ExecutionModel;
    config: Record<string, unknown>;
  }) {
    const patternIdFromConfig = positiveInt(input.config.patternId);
    const patternKeyFromConfig = typeof input.config.patternKey === 'string' ? input.config.patternKey.trim() : '';
    const patternsRepo = this.plugin.db.getRepository('agentLoopPatterns');
    const patternRecord = patternIdFromConfig
      ? await patternsRepo.findOne({ filterByTk: patternIdFromConfig })
      : patternKeyFromConfig
        ? await patternsRepo.findOne({ filter: { key: patternKeyFromConfig } })
        : null;
    if (!patternRecord) {
      throw new Error('Agent Loop pattern was not found for workflow node');
    }
    const patternPlain = toPlainRecord(patternRecord);
    const patternId = positiveInt(patternPlain.id);
    if (!patternId) throw new Error('Agent Loop pattern has an invalid identifier');

    const goal =
      typeof input.config.goal === 'string' && input.config.goal.trim() ? input.config.goal.trim() : undefined;
    const configuredTriggerKey =
      typeof input.config.triggerKey === 'string' && input.config.triggerKey.trim()
        ? input.config.triggerKey.trim()
        : '';
    const workflowType = String(input.execution.workflow?.type || '');
    const triggerType = workflowType === 'schedule' ? 'cron' : 'event';
    const triggerKey = configuredTriggerKey || `workflow:${String(input.execution.id)}:${String(input.nodeId)}`;

    const enqueued = await this.triggers.enqueue({
      patternId,
      triggerType,
      triggerKey,
      triggerPayload: {
        source: 'workflow',
        workflowId: input.execution.workflowId,
        workflowKey: input.execution.key,
        executionId: input.execution.id,
        nodeId: input.nodeId,
      },
      goal,
    });

    return {
      runId: read(enqueued.run, 'id'),
      created: enqueued.created,
      status: read(enqueued.run, 'status'),
      patternId,
      patternKey: String(patternPlain.key || ''),
    };
  }

  private async abortExecutionById(
    executionId: number,
    reason: (typeof EXECUTION_REASON)[keyof typeof EXECUTION_REASON] = EXECUTION_REASON.MANUAL_CANCEL,
  ) {
    const lock = await this.plugin.app.lockManager.tryAcquire(getExecutionLockKey(executionId), 10_000);
    await lock.runExclusive(async () => {
      const execution = (await this.plugin.db
        .getRepository('executions')
        .findOne({ filterByTk: executionId })) as ExecutionModel | null;
      if (execution && execution.status === 0) {
        await abortExecution(this.workflow, execution, { reason });
      }
    }, 60_000);
  }

  async reconcile() {
    if (this.stopping || !this.workflow.serving()) return;
    let lock: Awaited<ReturnType<typeof this.plugin.app.lockManager.tryAcquire>>;
    try {
      lock = await this.plugin.app.lockManager.tryAcquire('agent-loop:workflow-reconcile');
    } catch (error) {
      if (isLockAcquireError(error)) return;
      throw error;
    }

    await lock.runExclusive(async () => {
      const waitingRuns = await this.plugin.db.getRepository('agentLoopRuns').find({
        filter: {
          runtimeVersion: 'control-plane-v2',
          status: { $in: ['waiting_approval', 'waiting_human', 'paused'] },
        },
        fields: ['id'],
        limit: 100,
      });
      for (const row of waitingRuns) {
        const runId = positiveInt(read(row, 'id'));
        if (runId) await this.syncRunGates(runId);
      }

      const gates = await this.plugin.db.getRepository('agentLoopHumanGates').find({
        filter: {
          workflowCompletedAt: null,
          ...(this.gateCursor == null ? {} : { id: { $gt: this.gateCursor } }),
        },
        sort: ['id'],
        limit: 100,
      });
      this.gateCursor =
        gates.length === 100 ? positiveInt(read(gates[gates.length - 1], 'id')) ?? undefined : undefined;
      for (const gate of gates) {
        await this.reconcileGate(gate);
      }
    }, 60_000);
  }

  private async reconcileGate(gateModel: Model) {
    const gate = toPlainRecord(gateModel);
    const gateId = positiveInt(gate.id);
    const runId = positiveInt(gate.runId);
    if (!gateId || !runId) return;

    await this.syncRunGates(runId);
    await gateModel.reload();
    if (gateModel.get('workflowCompletedAt')) return;

    const executionId = positiveInt(gateModel.get('workflowExecutionId'));
    if (!executionId) {
      const createdAt = new Date(String(gateModel.get('createdAt'))).getTime();
      if (Date.now() - createdAt > 60_000) {
        const currentFlow = (await this.plugin.db.getRepository('workflows').findOne({
          filter: { key: LOOP_GATE_WORKFLOW_KEY, current: true, enabled: true },
        })) as WorkflowModel | null;
        if (currentFlow?.enabled) {
          await this.workflow.execute(
            currentFlow,
            { data: gateId },
            { force: true, eventKey: `agent-loop:gate:${gateId}` },
          );
        }
      }
      return;
    }

    const execution = (await this.plugin.db
      .getRepository('executions')
      .findOne({ filterByTk: executionId })) as ExecutionModel | null;
    if (!execution) return;
    if (execution.status == null) {
      await this.workflow.start(execution);
      return;
    }
    if (await this.workflow.abortExecutionIfExpired(execution)) {
      await gateModel.update({ settledDecision: 'aborted', workflowCompletedAt: new Date() });
      return;
    }
    if (execution.status !== 0) {
      if (execution.status === JOB_STATUS.REJECTED && !gateModel.get('settledDecision')) {
        await this.settleRejectedExecution(executionId);
        return;
      }
      await gateModel.update({ workflowCompletedAt: new Date() });
    }
  }

  private async settleRejectedExecution(executionId: number) {
    try {
      const result = await this.applyManualDecision(executionId);
      if (!result.applied) {
        await this.plugin.db
          .getModel('agentLoopHumanGates')
          .update(
            { settledDecision: 'aborted', workflowCompletedAt: new Date() },
            { where: { workflowExecutionId: executionId, workflowCompletedAt: null } },
          );
      }
    } catch (error) {
      if (error instanceof LoopRunAccessError && (error.status === 404 || error.status === 409)) {
        await this.plugin.db
          .getModel('agentLoopHumanGates')
          .update(
            { settledDecision: 'aborted', workflowCompletedAt: new Date() },
            { where: { workflowExecutionId: executionId, workflowCompletedAt: null } },
          );
        return;
      }
      throw error;
    }
  }
}
