// SPDX-License-Identifier: Apache-2.0

import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Plugin } from '@nocobase/server';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import definitions from '../collections/skill-definitions';
import executions from '../collections/skill-executions';
import requests from '../collections/skill-install-requests';
import { FileManager } from '../services/FileManager';
import { SkillRepositoryService } from '../services/SkillRepositoryService';
import { WorkflowSandboxRunner } from '../skill-hub/services/WorkflowSandboxRunner';
import { EXECUTE_KEY, SkillWorkflowService } from '../skill-hub/services/SkillWorkflowService';
import { registerInstallApprovals } from '../skill-hub/services/install-approvals';
import type { WorkflowModel } from '@nocobase/plugin-workflow';

let app: MockServer;
let service: SkillWorkflowService;
let files: FileManager;
let sandbox: WorkflowSandboxRunner;
const directory = mkdtempSync(join(tmpdir(), 'skill-workflow-'));
class Fixture extends Plugin {}
beforeAll(async () => {
  app = await getApp({ plugins: ['workflow-manual'], skipSupervisor: true });
  app.db.collection(definitions);
  app.db.collection(executions);
  app.db.collection(requests);
  await app.db.sync();
  await app.pm.add(Fixture, { name: 'skill-workflow-fixture', enabled: true });
  const plugin = app.pm.get<Fixture>('skill-workflow-fixture');
  files = new FileManager(directory);
  sandbox = new WorkflowSandboxRunner(app, files);
  service = new SkillWorkflowService(plugin, files, new SkillRepositoryService(directory), sandbox);
  service.load();
  registerInstallApprovals(plugin, service);
  await service.start();
}, 60000);
afterAll(async () => {
  await service?.stop();
  await app?.destroy();
  rmSync(directory, { recursive: true, force: true });
});

it('runs existing skill templates through a real collection workflow exactly once', async () => {
  const execute = vi.spyOn(sandbox, 'execute').mockImplementation(async (options) => {
    expect(options.code).toContain('/tmp/job/output');
    return { success: true, stdout: 'legacy-result', stderr: '', files: [], durationMs: 1 };
  });
  const skill = await app.db.getRepository('skillDefinitions').create({
    values: {
      name: 'legacy-report',
      toolName: 'skill_legacy_report',
      storageType: 'local',
      language: 'python',
      codeTemplate: 'print("{{outputDir}}")',
      timeoutSeconds: 20,
      enabled: true,
    },
  });
  const row = await app.db.getRepository('skillExecutions').create({
    values: {
      ...(await service.executionValues()),
      skillId: skill.id,
      skillSnapshot: skill.toJSON(),
      status: 'pending',
      inputArgs: '{}',
      createdAt: new Date(),
    },
  });
  await vi.waitFor(
    async () => {
      await row.reload();
      expect(row.status).toBe('succeeded');
      const execution = await app.db.getRepository('executions').findOne({ filterByTk: row.workflowExecutionId });
      expect(execution.status).toBe(1);
      await row.reload();
      expect(row.workflowCompletedAt).toBeTruthy();
    },
    { timeout: 15000 },
  );
  expect(row.stdout).toBe('legacy-result');
  expect(row.workflowJobId).toBeTruthy();
  await service.reconcile();
  expect(execute).toHaveBeenCalledTimes(1);
  const flow = await app.db.getRepository('workflows').findOne({ filter: { key: EXECUTE_KEY } });
  await flow.update({ title: 'Administrator edited' });
  await service.provision();
  expect(await app.db.getRepository('workflows').count({ filter: { key: EXECUTE_KEY } })).toBe(1);
  await flow.reload();
  expect(flow.title).toBe('Administrator edited');
  execute.mockRestore();
});

it('creates a native approval task without publishing generated code', async () => {
  const user = await app.db.getRepository('users').create({ values: { username: 'skill-admin' } });
  await app.db.getRepository('rolesUsers').create({ values: { userId: user.id, roleName: 'admin' } });
  const row = await app.db.getRepository('skillExecutions').create({
    values: {
      status: 'running',
      triggeredById: user.id,
      createdAt: new Date(),
    },
  });
  const output = files.getOutputDir(String(row.id));
  mkdirSync(join(output, 'generated-report'), { recursive: true });
  writeFileSync(join(output, 'generated-report', 'main.py'), 'print("approved")');
  writeFileSync(
    join(output, 'skill-hub-install.json'),
    JSON.stringify({
      autoInstall: true,
      skill: {
        name: 'generated-report',
        language: 'python',
        codeTemplate: 'print("approved")',
      },
    }),
  );
  await service.installations.request(String(row.id));
  const request = await app.db.getRepository('skillInstallRequests').findOne({ filter: { originExecutionId: row.id } });
  await vi.waitFor(
    async () => {
      await request.reload();
      const tasks = await app.db
        .getRepository('workflowManualTasks')
        .find({ filter: { executionId: request.workflowExecutionId } });
      expect(tasks.length).toBeGreaterThan(0);
    },
    { timeout: 15000 },
  );
  expect(await app.db.getRepository('skillDefinitions').count({ filter: { name: 'generated-report' } })).toBe(0);
  const task = await app.db
    .getRepository('workflowManualTasks')
    .findOne({ filter: { executionId: request.workflowExecutionId, userId: user.id } });
  const agent = await app.agent().login(user);
  const response = await agent.resource('skillInstallApprovals').get({ filterByTk: task.id });
  expect(response.status).toBe(200);
  expect(response.body.data.files[0].name).toBe('main.py');
  const forged = await agent
    .resource('workflowManualTasks')
    .submit({ filterByTk: task.id, values: { result: { _: 'approve', install: { fingerprint: 'wrong' } } } });
  expect(forged.status).toBe(403);
  const outsider = await app.db.getRepository('users').create({ values: { username: 'skill-outsider' } });
  const stranger = await app.agent().login(outsider);
  expect((await stranger.resource('skillInstallApprovals').get({ filterByTk: task.id })).status).toBe(404);
  const approved = await agent.resource('workflowManualTasks').submit({
    filterByTk: task.id,
    values: { result: { _: 'approve', install: { fingerprint: request.fingerprint } } },
  });
  expect(approved.status).toBe(202);
  await vi.waitFor(
    async () => {
      const installed = await app.db
        .getRepository('skillDefinitions')
        .findOne({ filter: { name: 'generated-report' } });
      expect(installed?.approvedPackageKey).toBe(request.packageKey);
    },
    { timeout: 15000 },
  );
});

for (const scenario of ['approve', 'reject', 'edited', 'tampered'] as const) {
  it(`installation ${scenario} respects the reviewed snapshot and stable tool identity`, async () => {
    const user = await app.db.getRepository('users').findOne({ filter: { username: 'skill-admin' } });
    const agent = await app.agent().login(user);
    const name = `proposal-${scenario}`;
    const original = await app.db.getRepository('skillDefinitions').create({
      values: {
        name,
        toolName: `fixed_${scenario}`,
        language: 'python',
        codeTemplate: 'print("old")',
        storageType: 'local',
      },
    });
    const row = await app.db
      .getRepository('skillExecutions')
      .create({ values: { status: 'running', triggeredById: user.id, createdAt: new Date() } });
    const output = files.getOutputDir(String(row.id));
    mkdirSync(join(output, name), { recursive: true });
    writeFileSync(join(output, name, 'main.py'), 'print("new")');
    writeFileSync(
      join(output, 'skill-hub-install.json'),
      JSON.stringify({ autoInstall: true, skill: { name, language: 'python', codeTemplate: 'print("new")' } }),
    );
    await service.installations.request(String(row.id));
    const request = await app.db
      .getRepository('skillInstallRequests')
      .findOne({ filter: { originExecutionId: row.id } });
    await vi.waitFor(
      async () => {
        await request.reload();
        expect(
          await app.db
            .getRepository('workflowManualTasks')
            .count({ filter: { executionId: request.workflowExecutionId } }),
        ).toBeGreaterThan(0);
      },
      { timeout: 10000 },
    );
    const task = await app.db
      .getRepository('workflowManualTasks')
      .findOne({ filter: { executionId: request.workflowExecutionId, userId: user.id } });
    if (scenario === 'edited') await original.update({ description: 'concurrent edit' });
    if (scenario === 'tampered')
      writeFileSync(join(directory, 'skills', request.packageKey, 'main.py'), 'print("changed")');
    const response = await agent.resource('workflowManualTasks').submit({
      filterByTk: task.id,
      values: {
        result: { _: scenario === 'reject' ? 'reject' : 'approve', install: { fingerprint: request.fingerprint } },
      },
    });
    expect(response.status).toBe(202);
    await vi.waitFor(
      async () => {
        const execution = await app.db.getRepository('executions').findOne({ filterByTk: request.workflowExecutionId });
        expect(execution.status).not.toBe(0);
      },
      { timeout: 10000 },
    );
    await original.reload();
    expect(original.toolName).toBe(`fixed_${scenario}`);
    expect(original.codeTemplate).toBe(scenario === 'approve' ? 'print("new")' : 'print("old")');
  });
}

it('repairs a missed trigger without replaying completed code', async () => {
  const flow = (await app.db.getRepository('workflows').findOne({ filter: { key: EXECUTE_KEY } })) as WorkflowModel;
  const trigger = service.workflow.triggers.get('collection');
  trigger.off(flow);
  const execute = vi
    .spyOn(sandbox, 'execute')
    .mockResolvedValue({ success: true, stdout: 'recovered', stderr: '', files: [], durationMs: 1 });
  const skill = await app.db.getRepository('skillDefinitions').findOne({ filter: { name: 'legacy-report' } });
  const row = await app.db.getRepository('skillExecutions').create({
    values: {
      ...(await service.executionValues()),
      skillId: skill.id,
      skillSnapshot: skill.toJSON(),
      status: 'pending',
      inputArgs: '{}',
      createdAt: new Date(Date.now() - 120000),
    },
  });
  trigger.on(flow);
  await service.reconcile();
  await vi.waitFor(
    async () => {
      await row.reload();
      expect(row.status).toBe('succeeded');
    },
    { timeout: 10000 },
  );
  await service.reconcile();
  expect(execute).toHaveBeenCalledTimes(1);
  execute.mockRestore();
});

it('cancels a running sandbox and its native workflow together', async () => {
  const execute = vi.spyOn(sandbox, 'execute').mockImplementation(
    (options) =>
      new Promise((resolve) => {
        options.signal?.addEventListener('abort', () =>
          resolve({ success: false, canceled: true, stdout: '', stderr: 'canceled', files: [], durationMs: 1 }),
        );
      }),
  );
  const skill = await app.db.getRepository('skillDefinitions').findOne({ filter: { name: 'legacy-report' } });
  const row = await app.db.getRepository('skillExecutions').create({
    values: {
      ...(await service.executionValues()),
      skillId: skill.id,
      skillSnapshot: skill.toJSON(),
      status: 'pending',
      inputArgs: '{}',
      createdAt: new Date(),
    },
  });
  await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce(), { timeout: 10000 });
  await service.cancel(String(row.id));
  await row.reload();
  expect(row.status).toBe('canceled');
  const execution = await app.db.getRepository('executions').findOne({ filterByTk: row.workflowExecutionId });
  expect(execution.status).toBeLessThan(0);
  execute.mockRestore();
});

it('removes unreferenced rejected skill installation snapshots while preserving active installed snapshots', async () => {
  const installedSkill = await app.db
    .getRepository('skillDefinitions')
    .findOne({ filter: { name: 'generated-report' } });
  const rejectedRequest = await app.db.getRepository('skillInstallRequests').findOne({
    filter: { installedSkillId: null },
    sort: ['id'],
  });
  expect(installedSkill?.approvedPackageKey).toBeTruthy();
  expect(rejectedRequest?.packageKey).toBeTruthy();

  await vi.waitFor(
    async () => {
      await rejectedRequest.reload();
      expect(rejectedRequest.workflowCompletedAt).toBeTruthy();
    },
    { timeout: 10000 },
  );

  const removed = await service.installations.cleanupOrphanSnapshots(0);
  expect(removed).toBeGreaterThanOrEqual(1);
  expect(existsSync(join(directory, 'skills', String(installedSkill.approvedPackageKey)))).toBe(true);
  expect(existsSync(join(directory, 'skills', String(rejectedRequest.packageKey)))).toBe(false);
});
