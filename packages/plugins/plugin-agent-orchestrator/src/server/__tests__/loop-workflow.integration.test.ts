// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import type { WorkflowModel } from '@nocobase/plugin-workflow';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import actionApprovals from '../collections/agent-loop-action-approvals';
import artifacts from '../collections/agent-loop-artifacts';
import controlSettings from '../collections/agent-loop-control-settings';
import events from '../collections/agent-loop-events';
import harnessProfileVersions from '../collections/agent-harness-profile-versions';
import harnessProfiles from '../collections/agent-harness-profiles';
import humanGates from '../collections/agent-loop-human-gates';
import orchestratorConfig from '../collections/orchestrator-config';
import patterns from '../collections/agent-loop-patterns';
import runs from '../collections/agent-loop-runs';
import steps from '../collections/agent-loop-steps';
import { registerAgentLoopResource } from '../resources/agent-loop';
import { registerAgentLoopApprovalResource } from '../resources/agent-loop-approval';
import { registerLoopGateTasks } from '../resources/loop-gate-tasks';
import { compileHarness } from '../services/HarnessCompiler';
import { loopPatternPolicySchema } from '../services/LoopPatternSchema';
import { LoopRunStateMachine } from '../services/LoopRunStateMachine';
import {
  LOOP_ENQUEUE_NODE,
  LOOP_GATE_WORKFLOW_KEY,
  LOOP_TASK_TYPE,
  LoopWorkflowService,
} from '../services/LoopWorkflowService';

let app: MockServer;
let service: LoopWorkflowService;

class LoopWorkflowFixture extends Plugin {}

const compiledDefaultHarness = {
  effective: compileHarness([{ source: 'test', settings: { tools: { allow: ['readFile', 'editFile'] } } }]),
};

beforeAll(async () => {
  app = await getApp({ plugins: ['workflow-manual'], skipSupervisor: true });
  app.db.collection(controlSettings);
  app.db.collection(harnessProfiles);
  app.db.collection(harnessProfileVersions);
  app.db.collection(orchestratorConfig);
  app.db.collection(patterns);
  app.db.collection(runs);
  app.db.collection(steps);
  app.db.collection(events);
  app.db.collection(artifacts);
  app.db.collection(actionApprovals);
  app.db.collection(humanGates);

  app.db.collection({
    name: 'aiEmployees',
    autoGenId: false,
    fields: [
      { name: 'username', type: 'string', primaryKey: true },
      { name: 'nickname', type: 'string' },
      { name: 'enabled', type: 'boolean', defaultValue: true },
      { name: 'tools', type: 'json', defaultValue: [] },
      { name: 'skillSettings', type: 'json', defaultValue: {} },
    ],
  });

  await app.db.sync();
  await app.db.getRepository('aiEmployees').create({
    values: { username: 'lead-agent', nickname: 'Lead', enabled: true, tools: ['readFile'] },
  });
  await app.db.getRepository('aiEmployees').create({
    values: { username: 'maker-agent', nickname: 'Maker', enabled: true, tools: ['editFile'] },
  });
  await app.db.getRepository('aiEmployees').create({
    values: { username: 'verifier-agent', nickname: 'Verifier', enabled: true, tools: ['readFile'] },
  });
  for (const tag of ['default', 'safe']) {
    const profile = await app.db.getRepository('agentHarnessProfiles').create({
      values: { tag, title: tag, enabled: true },
    });
    const version = await app.db.getRepository('agentHarnessProfileVersions').create({
      values: {
        profileId: profile.id,
        version: 1,
        schemaVersion: 1,
        status: 'published',
        settings: {},
        publishedAt: new Date(),
      },
    });
    await profile.update({ currentVersionId: version.id });
  }

  await app.pm.add(LoopWorkflowFixture, { name: 'loop-workflow-fixture', enabled: true });
  const plugin = app.pm.get<LoopWorkflowFixture>('loop-workflow-fixture');

  app.acl.allow(
    'agentLoops',
    [
      'list',
      'get',
      'runNow',
      'pause',
      'resume',
      'cancel',
      'retry',
      'escalate',
      'acceptResult',
      'rejectResult',
      'status',
    ],
    'loggedIn',
  );
  app.acl.allow('agentLoopApprovals', ['list', 'get', 'decide'], 'loggedIn');

  service = new LoopWorkflowService(plugin);
  service.load();
  registerAgentLoopResource(plugin);
  registerAgentLoopApprovalResource(plugin);
  registerLoopGateTasks(plugin, service);
  await service.start();
}, 60_000);

afterAll(async () => {
  await service?.stop();
  await app?.destroy();
});

describe('LoopWorkflowService native Task Center & workflow integration', () => {
  it('surfaces waiting_approval in Task Center for all assignees and applies editedInput on submit', async () => {
    const owner = await app.db.getRepository('users').create({ values: { username: 'loop-owner' } });
    const approver = await app.db.getRepository('users').create({ values: { username: 'loop-approver' } });
    const outsider = await app.db.getRepository('users').create({ values: { username: 'loop-outsider' } });

    const policy = loopPatternPolicySchema.parse({
      actions: { approvalAssigneeIds: [owner.id, approver.id], approvalTimeoutMs: 3_600_000 },
    });

    const run = await app.db.getRepository('agentLoopRuns').create({
      values: {
        rootRunId: 'root-approval-1',
        runtimeVersion: 'control-plane-v2',
        userId: owner.id,
        goal: 'Update configuration safely',
        status: 'running',
        approvalStatus: 'none',
        policySnapshot: policy,
        leaderUsername: 'lead-agent',
        verifierUsername: 'verifier-agent',
      },
    });

    const approval = await app.db.getRepository('agentLoopActionApprovals').create({
      values: {
        runId: run.id,
        toolCallId: 'call-edit-1',
        toolName: 'editFile',
        actionType: 'tool_call',
        proposedInput: { path: 'config.yml', mode: 'unsafe' },
        inputHash: 'hash-edit-1',
        reason: 'Tool "editFile" requires human approval under this pattern\'s policy.',
        status: 'pending',
        assignedToId: owner.id,
        requestedById: owner.id,
        requestedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    await run.update({ status: 'waiting_approval', approvalStatus: 'pending' });

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        try {
          const gate = await app.db
            .getRepository('agentLoopHumanGates')
            .findOne({ filter: { gateKey: `action:${approval.id}` } });
          const tasks = gate?.workflowExecutionId
            ? await app.db
                .getRepository('workflowManualTasks')
                .find({ filter: { executionId: gate.workflowExecutionId } })
            : [];
          if (tasks.length === 2) {
            resolve();
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error(`Timed out waiting for manual tasks (found ${tasks.length})`));
            return;
          }
          setTimeout(check, 100);
        } catch (err) {
          reject(err);
        }
      };
      check();
    });

    const gate = await app.db
      .getRepository('agentLoopHumanGates')
      .findOne({ filter: { gateKey: `action:${approval.id}` } });
    const approverTask = await app.db
      .getRepository('workflowManualTasks')
      .findOne({ filter: { executionId: gate.workflowExecutionId, userId: approver.id } });

    const strangerAgent = await app.agent().login(outsider);
    expect((await strangerAgent.resource('agentLoopGateTasks').get({ filterByTk: approverTask.id })).status).toBe(404);

    const approverAgent = await app.agent().login(approver);
    const approvalsTabRes = await approverAgent.resource('agentLoopApprovals').list({ filter: { status: 'pending' } });
    expect(approvalsTabRes.status).toBe(200);
    expect(approvalsTabRes.body.data.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: approval.id, runId: run.id })]),
    );
    const runsTabRes = await approverAgent.resource('agentLoops').list({ filter: { id: run.id } });
    expect(runsTabRes.status).toBe(200);
    expect(runsTabRes.body.data.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: run.id })]));

    const taskListRes = await approverAgent.resource('agentLoopGateTasks').list({ status: 'pending' });
    expect(taskListRes.status).toBe(200);
    expect(taskListRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: approverTask.id,
          kind: 'action_approval',
          runId: run.id,
          toolName: 'editFile',
          pending: true,
        }),
      ]),
    );

    const countsRes = await approverAgent.resource('userWorkflowTasks').listMine();
    expect(countsRes.status).toBe(200);
    expect(countsRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: LOOP_TASK_TYPE,
          stats: expect.objectContaining({ pending: 1, all: 1 }),
        }),
      ]),
    );

    const workflowStatsRes = await approverAgent.resource('userWorkflowTaskStats').listMine({ type: LOOP_TASK_TYPE });
    expect(workflowStatsRes.status).toBe(200);
    expect(workflowStatsRes.body.data).toEqual([
      expect.objectContaining({
        workflowKey: LOOP_GATE_WORKFLOW_KEY,
        stats: { pending: 1, all: 1 },
      }),
    ]);

    const detailRes = await approverAgent.resource('agentLoopGateTasks').get({ filterByTk: approverTask.id });
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.proposedInput).toEqual({ path: 'config.yml', mode: 'unsafe' });

    const submitRes = await approverAgent.resource('workflowManualTasks').submit({
      filterByTk: approverTask.id,
      values: {
        result: {
          _: 'approve',
          gate: {
            note: 'Sanitized mode to safe',
            editedInput: { path: 'config.yml', mode: 'safe' },
          },
        },
      },
    });
    expect(submitRes.status).toBe(202);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        try {
          await run.reload();
          await approval.reload();
          if (run.status === 'queued' && approval.status === 'approved') {
            resolve();
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error(`Timed out waiting for run requeue (run=${run.status}, approval=${approval.status})`));
            return;
          }
          setTimeout(check, 100);
        } catch (err) {
          reject(err);
        }
      };
      check();
    });

    expect(approval.decidedById).toBe(approver.id);
    expect(approval.decisionNote).toBe('Sanitized mode to safe');
    expect(approval.editedInput).toEqual({ path: 'config.yml', mode: 'safe' });
    expect(run.approvalStatus).toBe('decided');
  });

  it('propagates a Task Center reject (-5) into LoopRunRepository.decideApproval and requeues the run', async () => {
    const owner = await app.db.getRepository('users').findOne({ filter: { username: 'loop-owner' } });
    const run = await app.db.getRepository('agentLoopRuns').create({
      values: {
        rootRunId: 'root-reject-1',
        runtimeVersion: 'control-plane-v2',
        userId: owner.id,
        goal: 'Dangerous shell command',
        status: 'running',
        approvalStatus: 'none',
        policySnapshot: loopPatternPolicySchema.parse({}),
      },
    });
    const approval = await app.db.getRepository('agentLoopActionApprovals').create({
      values: {
        runId: run.id,
        toolCallId: 'call-rm-1',
        toolName: 'runShell',
        actionType: 'escalation',
        proposedInput: { cmd: 'rm -rf /tmp/data' },
        inputHash: 'hash-rm-1',
        status: 'pending',
        assignedToId: owner.id,
        requestedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    await run.update({ status: 'waiting_approval', approvalStatus: 'pending' });

    let taskId = 0;
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        const gate = await app.db
          .getRepository('agentLoopHumanGates')
          .findOne({ filter: { gateKey: `action:${approval.id}` } });
        const task = gate?.workflowExecutionId
          ? await app.db
              .getRepository('workflowManualTasks')
              .findOne({ filter: { executionId: gate.workflowExecutionId, userId: owner.id } })
          : null;
        if (task) {
          taskId = Number(task.id);
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for reject manual task'));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });

    const ownerAgent = await app.agent().login(owner);
    const submitRes = await ownerAgent.resource('workflowManualTasks').submit({
      filterByTk: taskId,
      values: { result: { _: 'reject', gate: { note: 'Do not delete data' } } },
    });
    expect(submitRes.status).toBe(202);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        await run.reload();
        await approval.reload();
        if (run.status === 'queued' && approval.status === 'rejected') {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for rejection apply (run=${run.status}, approval=${approval.status})`));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });

    expect(approval.decisionNote).toBe('Do not delete data');
  });

  it('handles waiting_human retry, reject, and L2 acceptResult in Task Center', async () => {
    const owner = await app.db.getRepository('users').findOne({ filter: { username: 'loop-owner' } });
    const ownerAgent = await app.agent().login(owner);

    const run = await app.db.getRepository('agentLoopRuns').create({
      values: {
        rootRunId: 'root-human-1',
        runtimeVersion: 'control-plane-v2',
        userId: owner.id,
        autonomyLevel: 'L2',
        goal: 'Refactor service module',
        status: 'waiting_human',
        escalationReason: 'Tool loop detected on grep',
        policySnapshot: loopPatternPolicySchema.parse({}),
      },
    });

    const waitForHumanTask = async (gateKey: string) => {
      let foundId = 0;
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 15_000;
        const check = async () => {
          const gate = await app.db.getRepository('agentLoopHumanGates').findOne({ filter: { gateKey } });
          const task = gate?.workflowExecutionId
            ? await app.db
                .getRepository('workflowManualTasks')
                .findOne({ filter: { executionId: gate.workflowExecutionId, userId: owner.id } })
            : null;
          if (task) {
            foundId = Number(task.id);
            resolve();
            return;
          }
          if (Date.now() > deadline) {
            reject(new Error(`Timed out waiting for human gate ${gateKey}`));
            return;
          }
          setTimeout(check, 100);
        };
        check();
      });
      return foundId;
    };

    const firstTaskId = await waitForHumanTask(`human:${run.id}:1`);

    // Cannot acceptResult without a passing verifier verdict
    const badAccept = await ownerAgent.resource('workflowManualTasks').submit({
      filterByTk: firstTaskId,
      values: { result: { _: 'accept', gate: {} } },
    });
    expect(badAccept.status).toBe(409);

    // Retry moves waiting_human -> queued
    const retryRes = await ownerAgent.resource('workflowManualTasks').submit({
      filterByTk: firstTaskId,
      values: { result: { _: 'retry', gate: { note: 'Retry cleanly' } } },
    });
    expect(retryRes.status).toBe(202);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        await run.reload();
        if (run.status === 'queued') {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`Expected queued after retry, got ${run.status}`));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });
    expect(run.escalationReason).toBeNull();

    // Second waiting_human episode with passing structured verifier verdict -> acceptResult succeeds
    const artifact = await app.db.getRepository('agentLoopArtifacts').create({
      values: { runId: run.id, kind: 'diff', title: 'Service diff', producerUsername: 'maker-agent' },
    });
    await run.update({
      status: 'waiting_human',
      verifierVerdict: 'pass',
      verifierEvidence: {
        verdict: 'pass',
        summary: 'All checks passed.',
        checks: [{ name: 'goal', status: 'pass', evidenceArtifactIds: [artifact.id] }],
        residualRisks: [],
      },
      finalAnswer: 'Refactored cleanly.',
    });

    const secondTaskId = await waitForHumanTask(`human:${run.id}:2`);
    const acceptRes = await ownerAgent.resource('workflowManualTasks').submit({
      filterByTk: secondTaskId,
      values: { result: { _: 'accept', gate: { note: 'LGTM, ship it' } } },
    });
    expect(acceptRes.status).toBe(202);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        await run.reload();
        if (run.status === 'succeeded') {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`Expected succeeded after accept, got ${run.status}`));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });
    expect(run.approvedById).toBe(owner.id);
  });

  it('aborts pending Task Center manual tasks when expireOverdueApprovals blocks the run', async () => {
    const owner = await app.db.getRepository('users').findOne({ filter: { username: 'loop-owner' } });
    const run = await app.db.getRepository('agentLoopRuns').create({
      values: {
        rootRunId: 'root-expire-1',
        runtimeVersion: 'control-plane-v2',
        userId: owner.id,
        goal: 'Expiring approval run',
        status: 'running',
        approvalStatus: 'none',
        policySnapshot: loopPatternPolicySchema.parse({}),
      },
    });
    const approval = await app.db.getRepository('agentLoopActionApprovals').create({
      values: {
        runId: run.id,
        toolCallId: 'call-exp-1',
        toolName: 'editFile',
        actionType: 'tool_call',
        proposedInput: { path: 'a.ts' },
        inputHash: 'hash-exp-1',
        status: 'pending',
        assignedToId: owner.id,
        requestedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await run.update({ status: 'waiting_approval', approvalStatus: 'pending' });

    let executionId = 0;
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        const gate = await app.db
          .getRepository('agentLoopHumanGates')
          .findOne({ filter: { gateKey: `action:${approval.id}` } });
        const tasks = gate?.workflowExecutionId
          ? await app.db
              .getRepository('workflowManualTasks')
              .find({ filter: { executionId: gate.workflowExecutionId } })
          : [];
        if (tasks.length === 1 && gate) {
          executionId = Number(gate.workflowExecutionId);
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for expiring gate task'));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });

    await approval.update({ expiresAt: new Date(Date.now() - 5_000) });
    const stateMachine = new LoopRunStateMachine(app.db);
    const blocked = await stateMachine.expireOverdueApprovals(new Date());
    expect(blocked).toContain(run.id);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        const execution = await app.db.getRepository('executions').findOne({ filterByTk: executionId });
        const task = await app.db.getRepository('workflowManualTasks').findOne({ filter: { executionId } });
        if (execution && execution.status !== 0 && task && task.status !== 0) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(
            new Error(`Expected aborted execution/task after expiry (exec=${execution?.status}, task=${task?.status})`),
          );
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });
  });

  it('enqueues an Agent Loop run from a workflow via agent-loop-enqueue instruction', async () => {
    const pattern = await app.db.getRepository('agentLoopPatterns').create({
      values: {
        key: 'nightly-audit',
        title: 'Nightly Audit',
        goalTemplate: 'Audit recent changes',
        enabled: true,
        autonomyLevel: 'L1',
        triggerType: 'event',
        eventKey: 'audit.requested',
        leaderUsername: 'lead-agent',
        makerUsernames: ['maker-agent'],
        verifierUsername: 'verifier-agent',
        policy: loopPatternPolicySchema.parse({}),
      },
    });

    const flow = (await app.db.getRepository('workflows').create({
      values: {
        key: 'test-enqueue-loop-flow',
        title: 'Trigger Nightly Audit',
        type: 'collection',
        sync: false,
        enabled: false,
        config: { collection: 'users', mode: 1 },
      },
    })) as WorkflowModel;

    await flow.createNode({
      key: 'enqueue_audit',
      type: LOOP_ENQUEUE_NODE,
      title: 'Enqueue Nightly Audit',
      config: {
        patternKey: 'nightly-audit',
        goal: 'Audit release branch',
        triggerKey: 'release-audit-v1',
      },
    });
    await flow.update({ enabled: true });

    await service.workflow.trigger(flow, { data: { id: 1 } }, { manually: true });

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        const run = await app.db.getRepository('agentLoopRuns').findOne({
          filter: { patternId: pattern.id, triggerKey: 'release-audit-v1' },
        });
        if (run) {
          expect(run.goal).toBe('Audit release branch');
          expect(run.status).toBe('queued');
          expect(run.leaderHarnessSnapshot).toBeTruthy();
          expect(compiledDefaultHarness).toBeTruthy();
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for agent-loop-enqueue workflow node'));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });
  });

  it('recovers a rejected manual task via reconcile() when applyManualDecision fails transiently', async () => {
    const owner = await app.db.getRepository('users').findOne({ filter: { username: 'loop-owner' } });
    const ownerAgent = await app.agent().login(owner);

    const run = await app.db.getRepository('agentLoopRuns').create({
      values: {
        rootRunId: 'root-reject-recover-1',
        runtimeVersion: 'control-plane-v2',
        userId: owner.id,
        autonomyLevel: 'L2',
        goal: 'Deploy migration safely',
        status: 'waiting_human',
        escalationReason: 'Manual sign-off required',
        policySnapshot: loopPatternPolicySchema.parse({}),
      },
    });

    let taskId = 0;
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = async () => {
        const gate = await app.db
          .getRepository('agentLoopHumanGates')
          .findOne({ filter: { gateKey: `human:${run.id}:1` } });
        const task = gate?.workflowExecutionId
          ? await app.db
              .getRepository('workflowManualTasks')
              .findOne({ filter: { executionId: gate.workflowExecutionId, userId: owner.id } })
          : null;
        if (task) {
          taskId = Number(task.id);
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for human review manual task'));
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });

    const originalApply = service.applyManualDecision.bind(service);
    let failedOnce = false;
    const applySpy = vi.spyOn(service, 'applyManualDecision').mockImplementation(async (executionId) => {
      if (!failedOnce) {
        failedOnce = true;
        throw new Error('simulated transient lock failure');
      }
      return originalApply(executionId);
    });

    try {
      const submitRes = await ownerAgent.resource('workflowManualTasks').submit({
        filterByTk: taskId,
        values: { result: { _: 'reject', gate: { note: 'Recovered after transient failure' } } },
      });
      expect(submitRes.status).toBe(202);

      await vi.waitFor(
        async () => {
          expect(failedOnce).toBe(true);
          const gate = await app.db
            .getRepository('agentLoopHumanGates')
            .findOne({ filter: { gateKey: `human:${run.id}:1` } });
          const execution = await app.db.getRepository('executions').findOne({ filterByTk: gate.workflowExecutionId });
          expect(execution.status).toBe(-5);
          expect(gate.workflowCompletedAt).toBeNull();
        },
        { timeout: 10_000 },
      );

      await service.reconcile();

      await run.reload();
      const gate = await app.db
        .getRepository('agentLoopHumanGates')
        .findOne({ filter: { gateKey: `human:${run.id}:1` } });
      expect(run.status).toBe('failed');
      expect(run.rejectionReason).toBe('Recovered after transient failure');
      expect(gate.settledDecision).toBe('reject');
      expect(gate.workflowCompletedAt).toBeTruthy();
    } finally {
      applySpy.mockRestore();
    }
  });
});
