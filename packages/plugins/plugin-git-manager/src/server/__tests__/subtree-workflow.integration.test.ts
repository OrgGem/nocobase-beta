// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import PluginGitManagerServer from '../plugin';
import { subtreeRunRefName } from '../actions/subtree';

type RecordGetter = { get(name: string): unknown };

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

function gitExec(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

interface ApprovalRowItem {
  id: number;
  runId: number;
  candidateAfterSha: string;
}

function extractApprovalRows(body: unknown): ApprovalRowItem[] {
  const payload = body as { data?: unknown; rows?: unknown } | undefined;
  if (Array.isArray(payload?.data)) return payload.data as ApprovalRowItem[];
  const nestedRows = (payload?.data as { rows?: unknown } | undefined)?.rows ?? payload?.rows;
  return Array.isArray(nestedRows) ? (nestedRows as ApprovalRowItem[]) : [];
}

describe('Git Subtree Sync -> Workflow & Manual Approval integration', () => {
  let app: MockServer;
  let agent: ReturnType<MockServer['agent']>;
  let fixtureRoot: string;
  let bareRemoteDir: string;
  let seedDir: string;
  let cloneDir: string;
  let originalBasePath: string | undefined;
  let actorId: number;
  let repositoryId: number;
  const fakeRemoteUrl = 'https://gitlab.com/team/subtree-fixture.git';

  beforeAll(async () => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'git-subtree-workflow-'));
    originalBasePath = process.env.GIT_REPOS_BASE_PATH;
    process.env.GIT_REPOS_BASE_PATH = fixtureRoot;

    bareRemoteDir = join(fixtureRoot, 'remote.git');
    seedDir = join(fixtureRoot, 'seed');
    cloneDir = join(fixtureRoot, 'local-clone');

    execFileSync('git', ['init', '--bare', '--initial-branch=main', bareRemoteDir], { stdio: 'ignore' });
    mkdirSync(seedDir);
    execFileSync('git', ['init', '--initial-branch=main', seedDir], { stdio: 'ignore' });
    mkdirSync(join(seedDir, 'packages', 'app'), { recursive: true });
    writeFileSync(join(seedDir, 'packages', 'app', 'index.ts'), 'export const version = 1;\n');
    writeFileSync(join(seedDir, 'README.md'), '# Monorepo\n');
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A']);
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init main']);
    gitExec(seedDir, ['remote', 'add', 'origin', bareRemoteDir]);
    gitExec(seedDir, ['push', 'origin', 'main']);

    // Clone into localPath and rewrite fake HTTPS URL to the local bare file:// URL via local .git/config
    execFileSync('git', ['clone', bareRemoteDir, cloneDir], { stdio: 'ignore' });
    const bareFileUrl = pathToFileURL(bareRemoteDir).toString();
    gitExec(cloneDir, ['remote', 'set-url', 'origin', fakeRemoteUrl]);
    gitExec(cloneDir, ['config', `url.${bareFileUrl}.insteadOf`, fakeRemoteUrl]);

    app = await getApp({
      acl: true,
      registerActions: true,
      database: { storage: join(fixtureRoot, 'main.sqlite') },
      plugins: [
        'error-handler',
        'data-source-main',
        'workflow-manual',
        [PluginGitManagerServer, { name: 'plugin-git-manager' }],
      ],
      skipSupervisor: true,
    });

    const plugin = app.pm.get('plugin-git-manager') as PluginGitManagerServer;
    plugin.reviewService.stop();

    const user = (await app.db.getRepository('users').findOne()) as RecordGetter | null;
    if (!user) throw new Error('Expected default test user');
    actorId = Number(user.get('id'));
    agent = await app.agent().login(user);

    const account = (await app.db.getRepository('gitAccounts').create({
      values: {
        name: 'GitLab Bot',
        provider: 'gitlab',
        username: 'oauth2',
        pat: 'glpat-test-secret-token',
      },
    })) as RecordGetter;

    const repository = (await app.db.getRepository('gitRepositories').create({
      values: {
        name: 'Subtree Monorepo',
        repoUrl: fakeRemoteUrl,
        localPath: 'local-clone',
        defaultBranch: 'main',
        status: 'connected',
        gitAccountId: account.get('id'),
      },
    })) as RecordGetter;
    repositoryId = Number(repository.get('id'));
  }, 60_000);

  afterAll(async () => {
    await app?.destroy();
    if (originalBasePath === undefined) delete process.env.GIT_REPOS_BASE_PATH;
    else process.env.GIT_REPOS_BASE_PATH = originalBasePath;
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it('runs a non-approval subtree sync asynchronously through Workflow and pushes to remote', async () => {
    const createConfigRes = await agent.resource('gitSubtreeConfigs').create({
      values: {
        name: 'Deploy App Direct',
        repositoryId,
        sourceBranch: 'main',
        sourcePrefix: 'packages/app',
        sourcePrefixes: ['packages/app'],
        targetBranch: 'deploy/direct',
        remoteName: 'origin',
        defaultPolicy: 'fastForward',
        approvalMode: 'none',
        pushAfterRun: true,
        enabled: true,
      },
    });
    expect(createConfigRes.status).toBe(200);
    const configId = createConfigRes.body.data.id as number;

    const runRes = await agent.post('/gitManager:subtreeRun').send({
      configId,
      policy: 'fastForward',
      push: true,
    });
    expect(runRes.status).toBe(200);
    expect(runRes.body.data.data).toMatchObject({
      executionMode: 'workflow',
      approvalRequired: false,
      workflowKey: 'git-subtree-sync',
    });
    const runId = runRes.body.data.data.runId as number;

    const settled = await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: runId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && ['success', 'failed', 'conflict'].includes(String(row.get('status')))),
      'direct subtree workflow completion',
    );
    expect(settled?.get('status')).toBe('success');
    const splitSha = String(settled?.get('splitSha'));
    expect(splitSha).toMatch(/^[a-f0-9]{40}$/);

    // Remote bare repository received deploy/direct pointing to splitSha
    const remoteTargetSha = gitExec(bareRemoteDir, ['rev-parse', 'refs/heads/deploy/direct']);
    expect(remoteTargetSha).toBe(splitSha);

    // Temporary pin ref was cleaned up after publish
    const pinRefs = gitExec(cloneDir, ['for-each-ref', '--format=%(refname)', subtreeRunRefName(runId)]);
    expect(pinRefs).toBe('');
  });

  it('pauses replace runs at Manual approval, exposes Task Center detail, and publishes on Approve or cleans up on Reject', async () => {
    // Advance deploy/approval on remote with an unrelated commit so replace is required
    gitExec(seedDir, ['checkout', '-B', 'deploy/approval']);
    writeFileSync(join(seedDir, 'HOTFIX.txt'), 'diverged target commit\n');
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A']);
    gitExec(seedDir, [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-m',
      'diverged target',
    ]);
    const divergedTargetSha = gitExec(seedDir, ['rev-parse', 'HEAD']);
    gitExec(seedDir, ['push', 'origin', 'deploy/approval']);
    gitExec(seedDir, ['checkout', 'main']);

    const createConfigRes = await agent.resource('gitSubtreeConfigs').create({
      values: {
        name: 'Deploy App Approval Gate',
        repositoryId,
        sourceBranch: 'main',
        sourcePrefix: 'packages/app',
        sourcePrefixes: ['packages/app'],
        targetBranch: 'deploy/approval',
        remoteName: 'origin',
        defaultPolicy: 'replace',
        approvalMode: 'replaceOnly',
        approverIds: [actorId],
        pushAfterRun: true,
        enabled: true,
      },
    });
    expect(createConfigRes.status).toBe(200);
    const configId = createConfigRes.body.data.id as number;

    const previewRes = await agent.post('/gitManager:subtreePreview').send({ configId });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.data).toMatchObject({
      relationship: 'diverged',
      targetSha: divergedTargetSha,
    });

    // 1. Queue replace run and reject it at the approval gate
    const firstRunRes = await agent.post('/gitManager:subtreeReplace').send({
      configId,
      policy: 'replace',
      push: true,
      expectedTargetSha: divergedTargetSha,
    });
    expect(firstRunRes.status).toBe(200);
    const firstRunId = firstRunRes.body.data.data.runId as number;

    const pausedFirst = await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: firstRunId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && row.get('status') === 'awaiting_approval'),
      'first subtree run awaiting approval',
    );
    const candidateSha = String(pausedFirst?.get('candidateAfterSha'));
    expect(candidateSha).toMatch(/^[a-f0-9]{40}$/);

    // Verify temporary pin ref protects candidate commit while paused for human approval
    expect(gitExec(cloneDir, ['rev-parse', subtreeRunRefName(firstRunId)])).toBe(candidateSha);
    // Remote target branch must still be untouched while awaiting approval
    expect(gitExec(bareRemoteDir, ['rev-parse', 'refs/heads/deploy/approval'])).toBe(divergedTargetSha);

    const approvalsList = await waitForValue(
      async () => {
        const res = await agent.get('/gitManager:subtreeApprovals').query({ configId, status: 'pending' });
        return extractApprovalRows(res.body);
      },
      (rows) => rows.some((item) => Number(item.runId) === firstRunId),
      'pending subtree approval task in Task Center endpoint',
    );
    const firstTask = approvalsList.find((item) => Number(item.runId) === firstRunId);
    if (!firstTask) throw new Error('Expected first pending approval task');

    const detailRes = await agent.get('/gitManager:subtreeApproval').query({ filterByTk: firstTask.id });
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data).toMatchObject({
      runId: firstRunId,
      policy: 'replace',
      targetBeforeSha: divergedTargetSha,
      candidateAfterSha: candidateSha,
      pending: true,
    });

    // Reject via standard workflowManualTasks:submit
    const rejectRes = await agent
      .post('/workflowManualTasks:submit')
      .query({ filterByTk: firstTask.id })
      .send({
        result: {
          subtree: { candidateAfterSha: candidateSha },
          _: 'reject',
        },
      });
    expect([200, 202]).toContain(rejectRes.status);

    const rejectedRun = await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: firstRunId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && row.get('status') === 'rejected'),
      'rejected subtree run status',
    );
    expect(rejectedRun?.get('status')).toBe('rejected');
    expect(gitExec(bareRemoteDir, ['rev-parse', 'refs/heads/deploy/approval'])).toBe(divergedTargetSha);
    expect(gitExec(cloneDir, ['for-each-ref', '--format=%(refname)', subtreeRunRefName(firstRunId)])).toBe('');

    // 2. Queue second replace run and approve it
    const secondRunRes = await agent.post('/gitManager:subtreeReplace').send({
      configId,
      policy: 'replace',
      push: true,
      expectedTargetSha: divergedTargetSha,
    });
    expect(secondRunRes.status).toBe(200);
    const secondRunId = secondRunRes.body.data.data.runId as number;

    await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: secondRunId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && row.get('status') === 'awaiting_approval'),
      'second subtree run awaiting approval',
    );
    const secondTasks = await waitForValue(
      async () => {
        const res = await agent.get('/gitManager:subtreeApprovals').query({ configId, status: 'pending' });
        return extractApprovalRows(res.body);
      },
      (rows) => rows.some((item) => Number(item.runId) === secondRunId),
      'second pending subtree approval task',
    );
    const secondTask = secondTasks.find((item) => Number(item.runId) === secondRunId);
    if (!secondTask) throw new Error('Expected second pending approval task');

    const approveRes = await agent
      .post('/workflowManualTasks:submit')
      .query({ filterByTk: secondTask.id })
      .send({
        result: {
          subtree: { candidateAfterSha: secondTask.candidateAfterSha },
          _: 'approve',
        },
      });
    expect([200, 202]).toContain(approveRes.status);

    const publishedRun = await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: secondRunId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && ['success', 'failed', 'conflict'].includes(String(row.get('status')))),
      'approved subtree run publication',
    );
    expect(publishedRun?.get('status')).toBe('success');
    expect(Number(publishedRun?.get('approvedById'))).toBe(actorId);
    expect(gitExec(bareRemoteDir, ['rev-parse', 'refs/heads/deploy/approval'])).toBe(secondTask.candidateAfterSha);
    expect(gitExec(cloneDir, ['for-each-ref', '--format=%(refname)', subtreeRunRefName(secondRunId)])).toBe('');
  });

  it('aborts publication safely with conflict status if remote target branch moves while awaiting approval', async () => {
    gitExec(seedDir, ['checkout', '-B', 'deploy/cas-guard']);
    writeFileSync(join(seedDir, 'CAS.txt'), 'v1\n');
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A']);
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'cas v1']);
    const initialTargetSha = gitExec(seedDir, ['rev-parse', 'HEAD']);
    gitExec(seedDir, ['push', 'origin', 'deploy/cas-guard']);
    gitExec(seedDir, ['checkout', 'main']);

    const createConfigRes = await agent.resource('gitSubtreeConfigs').create({
      values: {
        name: 'CAS Guard Config',
        repositoryId,
        sourceBranch: 'main',
        sourcePrefix: 'packages/app',
        sourcePrefixes: ['packages/app'],
        targetBranch: 'deploy/cas-guard',
        remoteName: 'origin',
        defaultPolicy: 'merge',
        approvalMode: 'always',
        approverIds: [actorId],
        pushAfterRun: true,
        enabled: true,
      },
    });
    const configId = createConfigRes.body.data.id as number;

    const runRes = await agent.post('/gitManager:subtreeRun').send({
      configId,
      policy: 'merge',
      push: true,
    });
    const runId = runRes.body.data.data.runId as number;

    await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: runId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && row.get('status') === 'awaiting_approval'),
      'CAS test run awaiting approval',
    );
    expect(initialTargetSha).toMatch(/^[a-f0-9]{40}$/);

    // Advance remote target branch out-of-band while approval is pending
    gitExec(seedDir, ['checkout', 'deploy/cas-guard']);
    writeFileSync(join(seedDir, 'CAS.txt'), 'v2 concurrent remote commit\n');
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'add', '-A']);
    gitExec(seedDir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'cas v2']);
    const concurrentSha = gitExec(seedDir, ['rev-parse', 'HEAD']);
    gitExec(seedDir, ['push', 'origin', 'deploy/cas-guard']);
    gitExec(seedDir, ['checkout', 'main']);

    const tasks = await waitForValue(
      async () => {
        const res = await agent.get('/gitManager:subtreeApprovals').query({ configId, status: 'pending' });
        return extractApprovalRows(res.body);
      },
      (rows) => rows.some((item) => Number(item.runId) === runId),
      'pending CAS approval task',
    );
    const task = tasks.find((item) => Number(item.runId) === runId);
    if (!task) throw new Error('Expected pending CAS approval task');

    await agent
      .post('/workflowManualTasks:submit')
      .query({ filterByTk: task.id })
      .send({
        result: {
          subtree: { candidateAfterSha: task.candidateAfterSha },
          _: 'approve',
        },
      });

    const settled = await waitForValue(
      () => app.db.getRepository('gitSubtreeRuns').findOne({ filterByTk: runId }) as Promise<RecordGetter | null>,
      (row) => Boolean(row && ['conflict', 'failed', 'success'].includes(String(row.get('status')))),
      'CAS conflict settlement',
    );
    expect(settled?.get('status')).toBe('conflict');
    expect(String(settled?.get('error'))).toContain('Target branch changed while awaiting publish');
    expect(gitExec(bareRemoteDir, ['rev-parse', 'refs/heads/deploy/cas-guard'])).toBe(concurrentSha);
  });

  it('blocks direct HTTP create/update/destroy on gitSubtreeRuns outbox collection', async () => {
    const createAttempt = await agent.resource('gitSubtreeRuns').create({
      values: { configId: 1, policy: 'replace', workflowKey: 'git-subtree-sync' },
    });
    expect(createAttempt.status).toBe(403);
  });
});
