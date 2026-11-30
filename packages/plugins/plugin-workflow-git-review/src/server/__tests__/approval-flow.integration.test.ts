// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMProviderMeta } from '@nocobase/plugin-ai';
import { LLMProvider } from '@nocobase/plugin-ai';
import { EXECUTION_STATUS } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { vi } from 'vitest';
import PluginGitManagerServer from '../../../../plugin-git-manager/src/server/plugin';
import { resolveBackgroundReviewRoles } from '../../../../plugin-git-manager/src/server/actions/review';
import PluginWorkflowGitReviewServer from '../plugin';

type RecordGetter = { get(name: string): unknown };

const structuredReview = {
  verdict: 'findings',
  findings: [
    {
      title: 'Check null input before trim',
      severity: 'medium',
      file: 'src/index.ts',
      line: 1,
      description: 'Passing null into trim throws at runtime.',
      recommendation: 'Guard null/undefined before calling trim.',
    },
  ],
  coverage: { summary: 'Reviewed src/index.ts.', limitations: [] },
};

class ApprovalTestLLMProvider extends LLMProvider {
  createModel() {
    return null;
  }

  async invoke() {
    return {
      parsed: structuredReview,
      raw: {
        id: 'approval-test-llm',
        content: 'structured-review-output',
        additional_kwargs: {},
        response_metadata: { finish_reason: 'stop' },
        tool_calls: [],
      },
    };
  }
}

function numericId(record: RecordGetter): number {
  const id = Number(record.get('id'));
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Expected a positive database ID');
  return id;
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function stubGitHub(headSha: string, baseSha: string) {
  const postedComments: Array<{ prNumber: number; body: string }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = String(init?.method || 'GET').toUpperCase();

    if (url.pathname === '/user') {
      return jsonResponse({ id: 9001, login: 'review-bot' });
    }
    if (url.pathname === '/repos/gemvn90/pretext') {
      return jsonResponse({ id: 7701, html_url: 'https://github.com/gemvn90/pretext' });
    }
    const pullMatch = url.pathname.match(/^\/repos\/gemvn90\/pretext\/pulls\/(\d+)$/);
    if (pullMatch) {
      return jsonResponse({
        number: Number(pullMatch[1]),
        head: { sha: headSha, ref: `feature/pr-${pullMatch[1]}` },
        base: { sha: baseSha, ref: 'main' },
      });
    }
    if (url.pathname.startsWith('/repos/gemvn90/pretext/compare/')) {
      return jsonResponse({
        files: [
          {
            filename: 'src/index.ts',
            patch: '@@ -1 +1 @@\n-export const name = input;\n+export const name = input.trim();',
          },
        ],
      });
    }
    const commentMatch = url.pathname.match(/^\/repos\/gemvn90\/pretext\/issues\/(\d+)\/comments$/);
    if (commentMatch) {
      const prNumber = Number(commentMatch[1]);
      if (method === 'POST') {
        const parsed = typeof init?.body === 'string' ? (JSON.parse(init.body) as { body?: unknown }) : {};
        if (typeof parsed.body !== 'string') throw new Error('Expected GitHub PR comment body');
        postedComments.push({ prNumber, body: parsed.body });
        return jsonResponse({ id: 5000 + postedComments.length }, 201);
      }
      return jsonResponse([]);
    }
    throw new Error(`Unexpected GitHub request: ${method} ${url.pathname}`);
  });
  vi.stubGlobal('fetch', fetchMock as typeof fetch);
  return { postedComments };
}

async function waitForValue<T>(
  load: () => Promise<T>,
  ready: (value: T) => boolean,
  label: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await load();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('Git review -> user approval end-to-end flow', () => {
  let app: MockServer;
  let fixtureRoot: string;
  let originalRepoRoot: string | undefined;
  let actorId: number;
  let actorRoles: string[];
  let repositoryId: number;
  let flowId: number;
  let headSha: string;
  let baseSha: string;

  beforeAll(async () => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'git-review-user-approval-'));
    originalRepoRoot = process.env.GIT_REPOS_BASE_PATH;
    process.env.GIT_REPOS_BASE_PATH = fixtureRoot;

    const repoDir = join(fixtureRoot, 'pretext');
    mkdirSync(repoDir);
    execFileSync('git', ['init', '--initial-branch=main', repoDir], { stdio: 'ignore' });
    mkdirSync(join(repoDir, 'src'));
    writeFileSync(join(repoDir, 'src', 'index.ts'), 'export const name = input;\n');
    execFileSync('git', ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A'], {
      stdio: 'ignore',
    });
    execFileSync(
      'git',
      ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base'],
      { stdio: 'ignore' },
    );
    baseSha = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(join(repoDir, 'src', 'index.ts'), 'export const name = input.trim();\n');
    execFileSync('git', ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A'], {
      stdio: 'ignore',
    });
    execFileSync(
      'git',
      ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'head'],
      { stdio: 'ignore' },
    );
    headSha = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['-C', repoDir, 'remote', 'add', 'origin', 'https://github.com/gemvn90/pretext.git'], {
      stdio: 'ignore',
    });

    app = await getApp({
      acl: true,
      database: { storage: join(fixtureRoot, 'main.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'ai',
        'workflow-manual',
        [PluginGitManagerServer, { name: 'git-manager' }],
        [PluginWorkflowGitReviewServer, { name: 'workflow-git-review' }],
      ],
      skipSupervisor: true,
    });

    const gitManager = app.pm.get('git-manager') as PluginGitManagerServer;
    gitManager.reviewService.stop();

    const actor = await app.db.getRepository('users').findOne();
    if (!actor) throw new Error('Expected default test user');
    actorId = numericId(actor);
    actorRoles = await resolveBackgroundReviewRoles(app.db, actorId);

    const aiPlugin = app.pm.get('ai') as unknown as {
      aiManager: { llmProviders: Map<string, LLMProviderMeta> };
    };
    aiPlugin.aiManager.llmProviders.set('approval-test-provider', {
      title: 'Approval test LLM provider',
      provider: ApprovalTestLLMProvider,
    });

    await app.db.getRepository('llmServices').create({
      values: {
        name: 'approval-test-llm',
        title: 'Approval test LLM',
        provider: 'approval-test-provider',
        options: {},
        enabled: true,
        enabledModels: {
          mode: 'custom',
          models: [{ value: 'approval-model', label: 'Approval model' }],
        },
      },
    });
    await app.db.getRepository('aiEmployees').create({
      values: {
        username: 'atlas-reviewer',
        nickname: 'Atlas Reviewer',
        about: 'Code review assistant.',
        defaultPrompt: 'Review the diff carefully.',
        modelSettings: {
          enabled: true,
          llmService: 'approval-test-llm',
          model: 'approval-model',
        },
        enabled: true,
        builtIn: false,
        category: 'business',
      },
    });

    const account = await app.db.getRepository('gitAccounts').create({
      values: {
        name: 'GitHub Account',
        provider: 'github',
        baseUrl: 'https://github.com/',
        username: 'gemvn90',
        pat: 'ghp_test_token_123456',
      },
    });
    const repo = await app.db.getRepository('gitRepositories').create({
      values: {
        name: 'test-pretext',
        repoUrl: 'https://github.com/gemvn90/pretext',
        localPath: 'pretext',
        defaultBranch: 'main',
        gitAccountId: numericId(account),
      },
    });
    repositoryId = numericId(repo);

    const flow = await app.db.getRepository('gitReviewFlows').create({
      values: {
        name: 'test',
        repositoryId,
        enabled: true,
        triggerMode: 'both',
        postMode: 'manual',
        aiEmployeeUsername: 'atlas-reviewer',
        llmService: 'approval-test-llm',
        model: 'approval-model',
      },
    });
    flowId = numericId(flow);
    await app.db.getCollection('gitReviewFlows').model.update({ createdById: actorId }, { where: { id: flowId } });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.destroy();
    if (originalRepoRoot === undefined) delete process.env.GIT_REPOS_BASE_PATH;
    else process.env.GIT_REPOS_BASE_PATH = originalRepoRoot;
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it('provisions manual-approval workflow via HTTP setup with string approverIds (as sent by Settings UI)', async () => {
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    const setupRes = await agent.resource('workflowGitReview').setup({
      values: { flowId, template: 'quick', approverIds: [String(actorId)] },
    });
    expect(setupRes.status).toBe(200);
    expect(setupRes.body.data.enabled).toBe(true);
    expect(setupRes.body.data.blockers).toEqual([]);
    expect(setupRes.body.data.approverIds).toEqual([actorId]);
  });

  it('loads pending approval list and popup detail through NocoBase SDK resource calls (POST)', async () => {
    const { postedComments } = stubGitHub(headSha, baseSha);
    const gitManager = app.pm.get('git-manager') as PluginGitManagerServer;
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    const reviewId = await gitManager.reviewService.enqueue({
      flowId,
      repositoryId,
      targetType: 'mr',
      mrIid: 101,
      triggeredBy: 'manual',
      userId: actorId,
      actorRoles,
    });

    const request = await waitForValue(
      () => app.db.getRepository('gitReviewRequests').findOne({ filter: { reviewId } }),
      (row) => Boolean(row?.executionId != null && row.aiSettled && row.resultFingerprint),
      'PR #101 review checkpoint',
    );
    const task = await waitForValue(
      () =>
        app.db
          .getRepository('workflowManualTasks')
          .findOne({ filter: { executionId: request.executionId, status: 0 } }),
      (row) => row != null,
      'PR #101 pending manual approval task',
    );
    expect(postedComments).toHaveLength(0);

    // Both v1 List.Decorator and v2 WorkflowTasksPage invoke api.resource('workflowGitReview').approvals(...) -> POST!
    const approvalsRes = await agent.resource('workflowGitReview').approvals({
      page: 1,
      pageSize: 20,
      sort: ['-createdAt'],
    });
    expect(approvalsRes.status).toBe(200);
    expect(approvalsRes.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: task.id, reviewId })]),
    );

    // Client v2 getPopupRecord invokes api.resource('workflowGitReview').approval({ filterByTk }) -> POST!
    const detailRes = await agent.resource('workflowGitReview').approval({
      filterByTk: task.id,
    });
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data).toMatchObject({
      id: task.id,
      reviewId,
      fingerprint: String(request.resultFingerprint),
    });
  }, 60_000);

  it('tracks badge counts for git-review-approval and prevents broken blank tasks in My manual tasks', async () => {
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    // TasksCountsProvider (v1) and useWorkflowTaskCounts (v2) query userWorkflowTasks:listMine by registered task types.
    const countsRes = await agent.resource('userWorkflowTasks').listMine({
      filter: { type: ['manual', 'git-review-approval'] },
    });
    expect(countsRes.status).toBe(200);
    const statsByType = Object.fromEntries(
      (countsRes.body.data as Array<{ type: string; stats: { pending: number; all: number } }>).map((row) => [
        row.type,
        row.stats,
      ]),
    );
    expect(statsByType['git-review-approval']?.pending).toBeGreaterThanOrEqual(1);

    // Generic "My manual tasks" tab queries workflowManualTasks:listMine.
    // A managed Git review approval has no custom form schema (node.config.schema is undefined) and rejects submit without fingerprint.
    const genericManualList = await agent.resource('workflowManualTasks').listMine({
      filter: { status: 0, 'execution.status': 0 },
    });
    expect(genericManualList.status).toBe(200);
    expect(genericManualList.body.data).toHaveLength(0);
  });

  it('publishes approved review to GitHub PR, handles reject cleanly, and shows history in Completed / All tabs', async () => {
    const { postedComments } = stubGitHub(headSha, baseSha);
    const gitManager = app.pm.get('git-manager') as PluginGitManagerServer;
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    // Approve pending PR #101 review from previous test
    const firstReview = await app.db.getRepository('gitCodeReviews').findOne({ filter: { mrIid: 101 } });
    const firstRequest = await app.db
      .getRepository('gitReviewRequests')
      .findOne({ filter: { reviewId: firstReview?.id } });
    const firstTask = await app.db
      .getRepository('workflowManualTasks')
      .findOne({ filter: { executionId: firstRequest?.executionId, status: 0 } });
    if (!firstReview || !firstRequest || !firstTask) throw new Error('Expected pending PR #101 approval');

    const approveRes = await agent.resource('workflowManualTasks').submit({
      filterByTk: firstTask.id,
      values: { result: { review: { fingerprint: String(firstRequest.resultFingerprint) }, _: 'approve' } },
    });
    expect(approveRes.status).toBe(202);

    const postedReview = await waitForValue(
      () => app.db.getRepository('gitCodeReviews').findOne({ filterByTk: firstReview.id }),
      (row) => row?.postStatus === 'posted',
      'GitHub PR #101 comment publication',
    );
    await waitForValue(
      () => app.db.getRepository('gitReviewProjects').find({ filter: { activeInboxId: { $ne: null } } }),
      (rows) => rows.length === 0,
      'PR #101 project reservation release',
    );
    expect(postedReview?.status).toBe('completed');
    expect(postedComments).toHaveLength(1);
    expect(postedComments[0].prNumber).toBe(101);

    // Enqueue PR #102 and reject it
    const rejectReviewId = await gitManager.reviewService.enqueue({
      flowId,
      repositoryId,
      targetType: 'mr',
      mrIid: 102,
      triggeredBy: 'manual',
      userId: actorId,
      actorRoles,
    });
    const rejectRequest = await waitForValue(
      () => app.db.getRepository('gitReviewRequests').findOne({ filter: { reviewId: rejectReviewId } }),
      (row) => Boolean(row?.executionId != null && row.aiSettled && row.resultFingerprint),
      'PR #102 review checkpoint',
    );
    const rejectTask = await waitForValue(
      () =>
        app.db
          .getRepository('workflowManualTasks')
          .findOne({ filter: { executionId: rejectRequest.executionId, status: 0 } }),
      (row) => row != null,
      'PR #102 pending approval task',
    );

    const rejectRes = await agent.resource('workflowManualTasks').submit({
      filterByTk: rejectTask.id,
      values: { result: { review: { fingerprint: String(rejectRequest.resultFingerprint) }, _: 'reject' } },
    });
    expect(rejectRes.status).toBe(202);

    const rejectedReview = await waitForValue(
      () => app.db.getRepository('gitCodeReviews').findOne({ filterByTk: rejectReviewId }),
      (row) => row?.postStatus === 'rejected',
      'PR #102 rejected review status',
    );
    await waitForValue(
      () => app.db.getRepository('gitReviewProjects').find({ filter: { activeInboxId: { $ne: null } } }),
      (rows) => rows.length === 0,
      'PR #102 project reservation release',
    );
    expect(rejectedReview?.status).toBe('completed');
    expect(postedComments).toHaveLength(1);

    // Completed and All tabs in Task Center must list finished approval decisions via SDK POST as well as GET
    const completedRes = await agent.resource('workflowGitReview').approvals({ status: 'completed' });
    expect(completedRes.status).toBe(200);
    expect(completedRes.body.data.length).toBeGreaterThanOrEqual(2);
    expect(completedRes.body.data.map((item: { decision?: string }) => item.decision)).toEqual(
      expect.arrayContaining(['approve', 'reject']),
    );

    const allRes = await agent.resource('workflowGitReview').approvals({ status: 'all' });
    expect(allRes.status).toBe(200);
    expect(allRes.body.data.length).toBeGreaterThanOrEqual(2);

    const completedDetail = await agent.resource('workflowGitReview').approval({ filterByTk: firstTask.id });
    expect(completedDetail.status).toBe(200);
    expect(completedDetail.body.data).toMatchObject({
      id: firstTask.id,
      pending: false,
      decision: 'approve',
      postStatus: 'posted',
    });
  }, 60_000);

  it('keeps canvas Execute test dry-run without orphan manual tasks while HTTP triggerReview pauses at gr_approval', async () => {
    stubGitHub(headSha, baseSha);
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    const flow = await app.db.getRepository('gitReviewFlows').findOne({ filterByTk: flowId });
    const workflowId = flow?.workflowId;
    if (!workflowId) throw new Error('Expected provisioned workflowId');

    const diff =
      '--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-export const name = input;\n+export const name = input.trim();';
    const execRes = await agent.resource('workflows').execute({
      filterByTk: workflowId,
      values: { reviewTestDiff: diff },
    });
    expect(execRes.status).toBe(200);
    const executionId = execRes.body.data.execution.id;

    const execution = await waitForValue(
      () => app.db.getRepository('executions').findOne({ filterByTk: executionId }),
      (row) => row?.status !== EXECUTION_STATUS.STARTED,
      'manual test execution completion',
    );
    expect(execution.status).toBe(EXECUTION_STATUS.RESOLVED);
    expect(await app.db.getRepository('workflowManualTasks').count({ filter: { executionId } })).toBe(0);

    const triggerRes = await agent.resource('gitManager').triggerReview({
      values: {
        flowId,
        repositoryId,
        targetType: 'mr',
        mrIid: 103,
      },
    });
    expect(triggerRes.status).toBe(200);
    const triggeredReviewId = triggerRes.body.data.data.reviewId as number;

    const gitManager = app.pm.get('git-manager') as PluginGitManagerServer;
    await gitManager.reviewService.reconcile();

    const triggeredRequest = await waitForValue(
      () => app.db.getRepository('gitReviewRequests').findOne({ filter: { reviewId: triggeredReviewId } }),
      (row) => Boolean(row?.executionId != null && row.aiSettled && row.resultFingerprint),
      'HTTP triggerReview PR #103 checkpoint',
    );
    const pendingList = await waitForValue(
      () => agent.resource('workflowGitReview').approvals({}),
      (res) => Array.isArray(res.body?.data) && res.body.data.length > 0,
      'HTTP triggerReview PR #103 pending approval list',
    );
    expect(pendingList.status).toBe(200);
    expect(pendingList.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reviewId: triggeredReviewId,
          pending: true,
          executionId: triggeredRequest.executionId,
        }),
      ]),
    );
  }, 60_000);

  it('re-provisions a new workflow revision preserving template and approvers when a bound flow updates AI employee, model, or postMode', async () => {
    const actor = await app.db.getRepository('users').findOne({ filterByTk: actorId });
    if (!actor) throw new Error('Missing actor');
    const agent = await app.agent().login(actor);

    await app.db.getRepository('llmServices').update({
      filter: { name: 'approval-test-llm' },
      values: {
        enabledModels: {
          mode: 'custom',
          models: [
            { value: 'approval-model', label: 'Approval model' },
            { value: 'upgraded-review-model', label: 'Upgraded review model' },
          ],
        },
      },
    });
    await app.db.getRepository('aiEmployees').create({
      values: {
        username: 'sentinel-reviewer',
        nickname: 'Sentinel Reviewer',
        about: 'Security-focused reviewer persona.',
        defaultPrompt: 'Audit auth boundaries.',
        modelSettings: {
          enabled: true,
          llmService: 'approval-test-llm',
          model: 'approval-model',
        },
        enabled: true,
        builtIn: false,
        category: 'business',
      },
    });

    const editableFlow = await app.db.getRepository('gitReviewFlows').create({
      values: {
        name: 'editable-bound-flow',
        repositoryId,
        enabled: true,
        triggerMode: 'manual',
        postMode: 'manual',
        aiEmployeeUsername: 'atlas-reviewer',
        llmService: 'approval-test-llm',
        model: 'approval-model',
        instructions: 'Initial instructions',
      },
    });
    const editableFlowId = numericId(editableFlow);
    await app.db
      .getCollection('gitReviewFlows')
      .model.update({ createdById: actorId }, { where: { id: editableFlowId } });

    const initialSetup = await agent.resource('workflowGitReview').setup({
      values: { flowId: editableFlowId, template: 'full', approverIds: [String(actorId)] },
    });
    expect(initialSetup.status).toBe(200);
    expect(initialSetup.body.data.enabled).toBe(true);
    expect(initialSetup.body.data.template).toBe('full');
    const initialWorkflowId = initialSetup.body.data.workflowId;

    // Updating only instructions should NOT create a new workflow revision
    const instructionsOnlyRes = await agent.resource('gitReviewFlows').update({
      filterByTk: editableFlowId,
      values: { instructions: 'Updated instructions only' },
    });
    expect(instructionsOnlyRes.status).toBe(200);
    expect(instructionsOnlyRes.body.data[0].workflowId).toBe(initialWorkflowId);
    expect(instructionsOnlyRes.body.data[0].instructions).toBe('Updated instructions only');

    // Updating AI employee, model, and postMode via HTTP gitReviewFlows:update creates and activates a new revision
    const updateRes = await agent.resource('gitReviewFlows').update({
      filterByTk: editableFlowId,
      values: {
        aiEmployeeUsername: 'sentinel-reviewer',
        llmService: 'approval-test-llm',
        model: 'upgraded-review-model',
        postMode: 'auto',
        instructions: 'Focus on SQLi and SSRF',
      },
    });
    expect(updateRes.status).toBe(200);
    const updatedWorkflowId = updateRes.body.data[0].workflowId;
    expect(updatedWorkflowId).toBeTruthy();
    expect(updatedWorkflowId).not.toBe(initialWorkflowId);

    const resourcerPrefix = app.resourcer.options.prefix || '';
    const statusRes = await agent.get(`${resourcerPrefix}/workflowGitReview:status`);
    expect(statusRes.status).toBe(200);
    const flowStatus = statusRes.body.data.flows.find(
      (item: { flowId: number }) => Number(item.flowId) === editableFlowId,
    );
    expect(flowStatus).toMatchObject({
      workflowId: updatedWorkflowId,
      enabled: true,
      template: 'full',
      approverIds: [actorId],
      aiEmployeeUsername: 'sentinel-reviewer',
      model: 'upgraded-review-model',
      postMode: 'auto',
      blockers: [],
    });

    const newNodes = await app.db
      .getRepository('flow_nodes')
      .find({ filter: { workflowId: updatedWorkflowId }, sort: ['id'] });
    const llmNodes = newNodes.filter((node) => node.type === 'git-review-llm');
    expect(llmNodes).toHaveLength(4);
    for (const node of llmNodes) {
      expect(node.config.model).toBe('upgraded-review-model');
      expect(node.config.messages[0].message).toContain('Security-focused reviewer persona.');
    }
    expect(newNodes.some((node) => node.key === 'gr_approval')).toBe(false);

    // Auto-provisions immediately on HTTP gitReviewFlows:create with template & approverIds, and prunes excess 0-execution revisions
    const createdFlowRes = await agent.resource('gitReviewFlows').create({
      values: {
        name: 'auto-provisioned-on-create',
        repositoryId,
        enabled: true,
        triggerMode: 'both',
        postMode: 'manual',
        template: 'full',
        approverIds: [actorId],
        aiEmployeeUsername: 'atlas-reviewer',
        llmService: 'approval-test-llm',
        model: 'approval-model',
        instructions: 'Created directly from Git Manager UI',
      },
    });
    expect(createdFlowRes.status).toBe(200);
    const createdFlowData = Array.isArray(createdFlowRes.body.data)
      ? createdFlowRes.body.data[0]
      : createdFlowRes.body.data;
    const createdFlowId = Number(createdFlowData.id);
    const rev1Id = createdFlowData.workflowId;
    const createdWorkflowKey = createdFlowData.workflowKey;
    expect(rev1Id).toBeTruthy();
    expect(createdWorkflowKey).toBe(`git-review-${createdFlowId}`);
    const rev1 = await app.db.getRepository('workflows').findOne({ filterByTk: rev1Id });
    expect(rev1?.enabled).toBe(true);
    expect(rev1?.options?.gitReview?.template).toBe('full');
    expect(rev1?.options?.gitReview?.approverIds).toEqual([actorId]);

    // Trigger 2 consecutive template/model edits so 3 total revisions are created (0 executions each):
    // rev3 stays active, rev2 stays as 1 fallback revision, and rev1 (oldest unused) is automatically pruned
    const edit1Res = await agent.resource('gitReviewFlows').update({
      filterByTk: createdFlowId,
      values: { template: 'quick' },
    });
    expect(edit1Res.status).toBe(200);
    const rev2Id = edit1Res.body.data[0].workflowId;
    expect(rev2Id).not.toBe(rev1Id);

    const edit2Res = await agent.resource('gitReviewFlows').update({
      filterByTk: createdFlowId,
      values: { model: 'upgraded-review-model' },
    });
    expect(edit2Res.status).toBe(200);
    const rev3Id = edit2Res.body.data[0].workflowId;
    expect(rev3Id).not.toBe(rev2Id);

    const remainingRevisions = await app.db.getRepository('workflows').find({
      filter: { key: createdWorkflowKey },
      sort: ['-id'],
    });
    expect(remainingRevisions.map((item) => item.id)).toEqual([rev3Id, rev2Id]);
    expect(await app.db.getRepository('workflows').findOne({ filterByTk: rev1Id })).toBeNull();
    expect(await app.db.getRepository('flow_nodes').count({ filter: { workflowId: rev1Id } })).toBe(0);
  }, 60_000);
});
