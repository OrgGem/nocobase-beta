// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type { Database } from '@nocobase/database';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { SimpleGit } from 'simple-git';
import {
  assertLocalGitReady,
  createGit,
  getGit,
  resolveGitBinary,
  validateBranch,
  validateLocalPath,
  withAuth,
  withRepoLock,
  type RepoLockManager,
} from './git-actions';
import { getEffectiveActionParams } from '../repository-access';
import { getRepoAccount, type RepoAccountCredentials } from '../utils/get-repo-account';
import { redactError, redactPat } from '../utils/redact';
import type { GitSubtreeWorkflowService } from '../services/subtree-workflow-service';

export type SubtreePolicy = 'fastForward' | 'replace' | 'merge';
export type SubtreeApprovalMode = 'none' | 'replaceOnly' | 'always';
export type SubtreeRelationship = 'target-missing' | 'already-up-to-date' | 'fast-forward' | 'diverged';
export const SUBTREE_EXECUTION_MODE = 'workflow' as const;
export const SUBTREE_REPO_LOCK_TTL_MS = 30 * 60 * 1000;

export interface RecordLike {
  get(attribute: string): unknown;
}

export interface SubtreeConfig {
  id: number | string;
  name: string;
  repositoryId: number | string;
  sourceBranch: string;
  sourcePrefix: string;
  sourcePrefixes: string[];
  targetBranch: string;
  remoteName: string;
  defaultPolicy: SubtreePolicy;
  pushAfterRun: boolean;
  approvalMode: SubtreeApprovalMode;
  approverIds: Array<number | string>;
  enabled: boolean;
}

export interface PreviewResult {
  sourceSha: string;
  splitSha: string;
  targetExists: boolean;
  targetSha: string | null;
  relationship: SubtreeRelationship;
  recommendedPolicy: SubtreePolicy;
  availablePolicies: SubtreePolicy[];
}

export interface RunParams {
  configId: number | string;
  policy: SubtreePolicy;
  push: boolean;
  expectedTargetSha?: string;
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function subtreeRunRefName(runId: number | string): string {
  const safeId = String(runId).trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(safeId)) {
    throw new Error('Invalid subtree run identifier');
  }
  return `refs/nocobase/subtree-runs/${safeId}`;
}

export function validateSubtreeApprovalMode(mode: unknown): SubtreeApprovalMode {
  if (mode === 'none' || mode === 'replaceOnly' || mode === 'always') return mode;
  throw new Error('Invalid subtree approval mode');
}

export function validateApproverIds(raw: unknown): Array<number | string> {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('Invalid subtree approver list');
  const unique: Array<number | string> = [];
  for (const item of raw) {
    const valid =
      (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) ||
      (typeof item === 'string' && /^\d+$/.test(item.trim()));
    if (!valid) throw new Error('Invalid subtree approver list');
    const normalized = typeof item === 'number' ? item : Number(item.trim());
    if (!unique.some((existing) => String(existing) === String(normalized))) {
      unique.push(normalized);
    }
  }
  return unique;
}

export function requiresSubtreeApproval(approvalMode: SubtreeApprovalMode, policy: SubtreePolicy): boolean {
  if (approvalMode === 'always') return true;
  if (approvalMode === 'replaceOnly') return policy === 'replace';
  return false;
}

export function recordToConfig(record: RecordLike): SubtreeConfig {
  const storedPrefixes = record.get('sourcePrefixes');
  const sourcePrefix = stringValue(record.get('sourcePrefix'));
  const rawApproval = record.get('approvalMode');
  const rawDefaultPolicy = record.get('defaultPolicy');
  const rawApprovers = record.get('approverIds');
  return {
    id: record.get('id') as number | string,
    name: stringValue(record.get('name')),
    repositoryId: record.get('repositoryId') as number | string,
    sourceBranch: stringValue(record.get('sourceBranch')),
    sourcePrefix,
    sourcePrefixes: validateSubtreePrefixes(Array.isArray(storedPrefixes) ? storedPrefixes : [sourcePrefix]),
    targetBranch: stringValue(record.get('targetBranch')),
    remoteName: stringValue(record.get('remoteName'), 'origin') || 'origin',
    defaultPolicy: rawDefaultPolicy === 'replace' || rawDefaultPolicy === 'merge' ? rawDefaultPolicy : 'fastForward',
    pushAfterRun: record.get('pushAfterRun') !== false,
    approvalMode: rawApproval === 'replaceOnly' || rawApproval === 'always' ? rawApproval : 'none',
    approverIds: Array.isArray(rawApprovers) ? validateApproverIds(rawApprovers) : [],
    enabled: record.get('enabled') !== false,
  };
}

export function validateSubtreePrefix(prefix: string): string {
  const normalized = prefix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (!normalized || path.posix.isAbsolute(normalized) || /^[a-zA-Z]:\//.test(normalized)) {
    throw new Error('Source folder must be a non-empty relative path');
  }
  if (normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Source folder contains an invalid path segment');
  }
  return normalized;
}

export function validateSubtreePrefixes(prefixes: unknown[]): string[] {
  const normalized = Array.from(new Set(prefixes.map((prefix) => validateSubtreePrefix(stringValue(prefix))))).sort();
  for (const prefix of normalized) {
    if (normalized.some((candidate) => candidate !== prefix && prefix.startsWith(`${candidate}/`))) {
      throw new Error('Source folders cannot contain overlapping parent and child paths');
    }
  }
  return normalized;
}

export function validateRemoteName(remoteName: string): string {
  if (!/^(?!-)[a-zA-Z0-9._-]+$/.test(remoteName)) {
    throw new Error('Invalid Git remote name');
  }
  return remoteName;
}

export function validateSubtreePolicy(policy: unknown): SubtreePolicy {
  if (policy === 'fastForward' || policy === 'replace' || policy === 'merge') return policy;
  throw new Error('Invalid subtree update policy');
}

export function validateSubtreeConfigInput(values: Record<string, unknown>): void {
  const sourceBranch = stringValue(values.sourceBranch);
  const targetBranch = stringValue(values.targetBranch);
  if (sourceBranch) validateBranch(sourceBranch);
  if (targetBranch) validateBranch(targetBranch);
  if (sourceBranch && targetBranch && sourceBranch === targetBranch) {
    throw new Error('Source branch and target branch must be different');
  }
  if (values.sourcePrefixes !== undefined) {
    if (!Array.isArray(values.sourcePrefixes) || values.sourcePrefixes.length === 0) {
      throw new Error('At least one source folder is required');
    }
    validateSubtreePrefixes(values.sourcePrefixes);
  } else if (values.sourcePrefix !== undefined) {
    validateSubtreePrefix(stringValue(values.sourcePrefix));
  }
  if (values.remoteName !== undefined) validateRemoteName(stringValue(values.remoteName));
  if (values.defaultPolicy !== undefined) validateSubtreePolicy(values.defaultPolicy);
  if (values.approvalMode !== undefined) {
    const mode = validateSubtreeApprovalMode(values.approvalMode);
    if (mode !== 'none' && values.approverIds !== undefined) {
      const approvers = validateApproverIds(values.approverIds);
      if (approvers.length === 0) {
        throw new Error('At least one approver is required when subtree approval is enabled');
      }
    }
  } else if (values.approverIds !== undefined) {
    validateApproverIds(values.approverIds);
  }
}

export function validateRunAgainstPreview(
  policy: SubtreePolicy,
  preview: Pick<PreviewResult, 'relationship' | 'targetSha'>,
  expectedTargetSha?: string,
): void {
  if (policy === 'fastForward' && preview.relationship === 'diverged') {
    throw new Error('Target branch cannot be fast-forwarded to the new subtree commit');
  }
  if (policy === 'replace' && preview.targetSha) {
    if (!expectedTargetSha) throw new Error('Replace policy requires the preview target SHA');
    if (expectedTargetSha !== preview.targetSha) {
      throw new Error('Target branch changed after preview; run preview again');
    }
  }
}

export async function recoverStuckSubtreeRuns(app: {
  db: { getRepository: (name: string) => { update: (options: unknown) => Promise<unknown> } };
}): Promise<void> {
  const finishedAt = new Date();
  const staleBefore = new Date(finishedAt.getTime() - 60 * 60 * 1000);
  await app.db.getRepository('gitSubtreeRuns').update({
    filter: { executionMode: 'app', status: 'running', startedAt: { $lt: staleBefore } },
    values: { status: 'failed', finishedAt, error: 'Subtree run was interrupted by a server restart' },
  });
}

async function resolveOptionalRef(git: SimpleGit, ref: string): Promise<string | null> {
  try {
    return (await git.revparse(['--verify', ref])).trim();
  } catch {
    return null;
  }
}

async function isAncestor(git: SimpleGit, ancestor: string, descendant: string): Promise<boolean> {
  try {
    const ancestorSha = (await git.revparse([ancestor])).trim();
    const base = (await git.raw(['merge-base', ancestorSha, descendant])).trim();
    return Boolean(ancestorSha) && base === ancestorSha;
  } catch {
    return false;
  }
}

async function assertCleanWorkingTree(git: SimpleGit): Promise<void> {
  let isBare = false;
  try {
    isBare = (await git.raw(['rev-parse', '--is-bare-repository'])).trim() === 'true';
  } catch {
    isBare = false;
  }
  if (isBare) return;
  const status = await git.status();
  if (!status.isClean()) throw new Error('Repository working tree must be clean before running a subtree split');
}

async function assertGitBranchFormat(git: SimpleGit, branch: string): Promise<void> {
  try {
    await git.raw(['check-ref-format', '--branch', branch]);
  } catch {
    throw new Error(`Invalid branch name: ${branch}`);
  }
}

function isMissingRemoteRefError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /couldn't find remote ref|remote ref does not exist|no such ref was fetched/i.test(message);
}

async function fetchTargetBranchOnly(git: SimpleGit, remoteName: string, targetBranch: string): Promise<string | null> {
  const targetRef = `refs/remotes/${remoteName}/${targetBranch}`;
  try {
    await git.raw(['fetch', '--no-tags', remoteName, `+refs/heads/${targetBranch}:${targetRef}`]);
  } catch (error) {
    if (!isMissingRemoteRefError(error)) throw error;
    await git.raw(['update-ref', '-d', targetRef]).catch(() => undefined);
    return null;
  }
  return resolveOptionalRef(git, targetRef);
}

async function fetchSubtreeBranches(
  git: SimpleGit,
  remoteName: string,
  sourceBranch: string,
  targetBranch: string,
): Promise<{ sourceSha: string; targetSha: string | null }> {
  const sourceRef = `refs/remotes/${remoteName}/${sourceBranch}`;
  try {
    await git.raw(['fetch', '--no-tags', remoteName, `+refs/heads/${sourceBranch}:${sourceRef}`]);
  } catch (error) {
    if (isMissingRemoteRefError(error)) {
      throw new Error('Source branch was not found on the configured remote');
    }
    throw error;
  }
  const sourceSha = await resolveOptionalRef(git, sourceRef);
  if (!sourceSha) throw new Error('Source branch was not found on the configured remote');
  const targetSha = await fetchTargetBranchOnly(git, remoteName, targetBranch);
  return { sourceSha, targetSha };
}

async function createCombinedSnapshot(git: SimpleGit, sourceSha: string, prefixes: string[]): Promise<string> {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nocobase-git-snapshot-'));
  const indexPath = path.join(temporaryRoot, 'index');
  const repositoryRoot = (await git.revparse(['--show-toplevel'])).trim();
  const indexGit = createGit(repositoryRoot).env('GIT_INDEX_FILE', indexPath);
  try {
    await indexGit.raw(['read-tree', '--empty']);
    for (const prefix of prefixes) {
      const treeSha = (await git.revparse([`${sourceSha}:${prefix}`])).trim();
      await indexGit.raw(['read-tree', `--prefix=${prefix}/`, treeSha]);
    }
    const treeSha = (await indexGit.raw(['write-tree'])).trim();
    return (
      await git.raw([
        '-c',
        'user.name=NocoBase Git Manager',
        '-c',
        'user.email=git-manager@nocobase.local',
        'commit-tree',
        treeSha,
        '-m',
        `Snapshot selected folders from ${sourceSha}`,
      ])
    ).trim();
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

export async function createPreview(git: SimpleGit, config: SubtreeConfig): Promise<PreviewResult> {
  validateBranch(config.sourceBranch);
  validateBranch(config.targetBranch);
  if (config.sourceBranch === config.targetBranch) {
    throw new Error('Source branch and target branch must be different');
  }
  const prefixes = validateSubtreePrefixes(config.sourcePrefixes);
  const remoteName = validateRemoteName(config.remoteName);

  await assertCleanWorkingTree(git);
  await assertGitBranchFormat(git, config.sourceBranch);
  await assertGitBranchFormat(git, config.targetBranch);
  const { sourceSha, targetSha } = await fetchSubtreeBranches(
    git,
    remoteName,
    config.sourceBranch,
    config.targetBranch,
  );

  for (const prefix of prefixes) {
    let objectType = '';
    try {
      objectType = (await git.raw(['cat-file', '-t', `${sourceSha}:${prefix}`])).trim();
    } catch {
      throw new Error(`Source folder was not found in the selected source branch: ${prefix}`);
    }
    if (objectType !== 'tree') throw new Error(`Selected source path is not a folder: ${prefix}`);
  }

  const splitSha = await createCombinedSnapshot(git, sourceSha, prefixes);
  if (!/^[a-f0-9]{40,64}$/i.test(splitSha)) throw new Error('Git subtree split did not return a valid commit');

  let relationship: SubtreeRelationship = 'target-missing';
  if (targetSha === splitSha) relationship = 'already-up-to-date';
  else if (targetSha) relationship = (await isAncestor(git, targetSha, splitSha)) ? 'fast-forward' : 'diverged';

  return {
    sourceSha,
    splitSha,
    targetExists: !!targetSha,
    targetSha,
    relationship,
    recommendedPolicy: relationship === 'diverged' ? 'merge' : 'fastForward',
    availablePolicies: ['fastForward', 'replace', 'merge'],
  };
}

async function updateTargetRef(git: SimpleGit, config: SubtreeConfig, sha: string): Promise<void> {
  await git.raw(['branch', '-f', config.targetBranch, sha]);
}

async function pushTarget(
  git: SimpleGit,
  config: SubtreeConfig,
  sha: string,
  forceWithLeaseSha?: string,
): Promise<void> {
  const args = ['push'];
  if (forceWithLeaseSha) {
    args.push(`--force-with-lease=refs/heads/${config.targetBranch}:${forceWithLeaseSha}`);
  }
  args.push(config.remoteName, `${sha}:refs/heads/${config.targetBranch}`);
  await git.raw(args);
}

async function mergeTarget(git: SimpleGit, preview: PreviewResult): Promise<string> {
  if (!preview.targetSha) return preview.splitSha;

  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nocobase-git-subtree-'));
  const worktreePath = path.join(temporaryRoot, 'worktree');
  try {
    await git.raw(['worktree', 'add', '--detach', worktreePath, preview.targetSha]);
    const worktreeGit = createGit(worktreePath);
    try {
      await worktreeGit.raw([
        '-c',
        'user.name=NocoBase Git Manager',
        '-c',
        'user.email=git-manager@nocobase.local',
        'merge',
        preview.splitSha,
        '--allow-unrelated-histories',
        '--no-edit',
      ]);
    } catch (error) {
      await worktreeGit.raw(['merge', '--abort']).catch(() => undefined);
      throw new Error(`Subtree merge has conflicts: ${redactPat(redactError(error).message)}`);
    }
    return (await worktreeGit.revparse(['HEAD'])).trim();
  } finally {
    await git.raw(['worktree', 'remove', '--force', worktreePath]).catch(() => undefined);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

/**
 * Ensures a local Git directory exists on the executing worker node even when
 * worker pods do not share a pre-cloned working copy with app-main.
 */
async function ensureWorkerSubtreeGit(
  localPath: string,
  repoUrl: string,
  remoteName: string,
  app?: Parameters<typeof assertLocalGitReady>[1],
): Promise<SimpleGit> {
  if (fs.existsSync(path.join(localPath, '.git'))) {
    return assertLocalGitReady(localPath, app);
  }
  if (!resolveGitBinary()) {
    return assertLocalGitReady(localPath, app);
  }
  fs.mkdirSync(localPath, { recursive: true });
  const git = createGit(localPath);
  if (!fs.existsSync(path.join(localPath, '.git'))) {
    await git.init();
  }
  const existingRemote = (await git.raw(['config', '--get', `remote.${remoteName}.url`]).catch(() => '')).trim();
  if (!existingRemote) {
    await git.remote(['add', remoteName, repoUrl]);
  }
  return git;
}

export async function prepareSubtreeGitStage(params: {
  app?: { lockManager?: RepoLockManager } & Parameters<typeof assertLocalGitReady>[1];
  config: SubtreeConfig;
  repo: RecordLike;
  account: RepoAccountCredentials;
  runId: number | string;
  policy: SubtreePolicy;
  expectedTargetSha?: string;
}): Promise<{ preview: PreviewResult; candidateAfterSha: string }> {
  const localPath = validateLocalPath(stringValue(params.repo.get('localPath')));
  const repoUrl = stringValue(params.repo.get('repoUrl'));
  const remoteName = validateRemoteName(params.config.remoteName);
  const runRef = subtreeRunRefName(params.runId);
  const git = await ensureWorkerSubtreeGit(localPath, repoUrl, remoteName, params.app);

  return withAuth(
    git,
    localPath,
    repoUrl,
    params.account.pat,
    async () => {
      const preview = await createPreview(git, params.config);
      validateRunAgainstPreview(params.policy, preview, params.expectedTargetSha);
      const candidateAfterSha = params.policy === 'merge' ? await mergeTarget(git, preview) : preview.splitSha;
      // Anchor the split/merge commit to a dedicated ref so git gc cannot prune it while awaiting approval.
      await git.raw(['update-ref', runRef, candidateAfterSha]);
      return { preview, candidateAfterSha };
    },
    params.account.username,
    remoteName,
    params.app?.lockManager,
    SUBTREE_REPO_LOCK_TTL_MS,
  );
}

export async function publishSubtreeGitStage(params: {
  app?: { lockManager?: RepoLockManager } & Parameters<typeof assertLocalGitReady>[1];
  config: SubtreeConfig;
  repo: RecordLike;
  account: RepoAccountCredentials;
  runId: number | string;
  policy: SubtreePolicy;
  push: boolean;
  targetBeforeSha: string | null;
  candidateAfterSha: string;
}): Promise<{ targetAfterSha: string }> {
  const localPath = validateLocalPath(stringValue(params.repo.get('localPath')));
  const repoUrl = stringValue(params.repo.get('repoUrl'));
  const remoteName = validateRemoteName(params.config.remoteName);
  const runRef = subtreeRunRefName(params.runId);
  const git = await ensureWorkerSubtreeGit(localPath, repoUrl, remoteName, params.app);

  return withAuth(
    git,
    localPath,
    repoUrl,
    params.account.pat,
    async () => {
      const verifiedCandidate = await resolveOptionalRef(git, `${params.candidateAfterSha}^{commit}`);
      if (!verifiedCandidate || verifiedCandidate !== params.candidateAfterSha) {
        throw new Error('Prepared subtree commit is no longer available in local repository; run subtree split again');
      }

      const currentRemoteTarget = await fetchTargetBranchOnly(git, remoteName, params.config.targetBranch);
      if ((currentRemoteTarget ?? null) !== (params.targetBeforeSha ?? null)) {
        throw new Error('Target branch changed while awaiting publish; run subtree split again');
      }

      if (params.push) {
        await pushTarget(
          git,
          params.config,
          params.candidateAfterSha,
          params.policy === 'replace' && params.targetBeforeSha ? params.targetBeforeSha : undefined,
        );
        await git
          .raw(['update-ref', `refs/remotes/${remoteName}/${params.config.targetBranch}`, params.candidateAfterSha])
          .catch(() => undefined);
      } else {
        await updateTargetRef(git, params.config, params.candidateAfterSha);
      }

      await git.raw(['update-ref', '-d', runRef]).catch(() => undefined);
      return { targetAfterSha: params.candidateAfterSha };
    },
    params.account.username,
    remoteName,
    params.app?.lockManager,
    SUBTREE_REPO_LOCK_TTL_MS,
  );
}

export async function cleanupSubtreeRunRef(params: {
  app?: { lockManager?: RepoLockManager };
  repo: RecordLike;
  runId: number | string;
}): Promise<void> {
  try {
    const localPath = validateLocalPath(stringValue(params.repo.get('localPath')));
    if (!fs.existsSync(path.join(localPath, '.git')) || !resolveGitBinary()) return;
    const runRef = subtreeRunRefName(params.runId);
    const git = createGit(localPath);
    await withRepoLock(
      localPath,
      async () => {
        await git.raw(['update-ref', '-d', runRef]).catch(() => undefined);
      },
      params.app?.lockManager,
    );
  } catch {
    // Best-effort cleanup of temporary subtree run ref.
  }
}

export async function loadSubtreeConfigAndRepository(db: Database, configId: number | string) {
  const configRecord = await db.getRepository('gitSubtreeConfigs').findOne({ filterByTk: configId });
  if (!configRecord) {
    throw Object.assign(new Error('Subtree configuration not found'), { status: 404 });
  }
  const config = recordToConfig(configRecord as RecordLike);
  if (!config.enabled) {
    throw Object.assign(new Error('Subtree configuration is disabled'), { status: 400 });
  }

  const repo = await db.getRepository('gitRepositories').findOne({ filterByTk: config.repositoryId });
  if (!repo) {
    throw Object.assign(new Error('Repository not found'), { status: 404 });
  }
  const account = await getRepoAccount(db, repo);
  if (!account) {
    throw Object.assign(new Error('Repository has no Git account configured'), { status: 400 });
  }

  return { configRecord: configRecord as RecordLike, config, repo: repo as RecordLike, account };
}

function getSubtreeWorkflowService(ctx: Context): GitSubtreeWorkflowService {
  const plugin = (ctx.app.pm.get('plugin-git-manager') || ctx.app.pm.get('git-manager')) as unknown as {
    subtreeWorkflowService?: GitSubtreeWorkflowService;
  };
  if (!plugin?.subtreeWorkflowService?.isAvailable()) {
    ctx.throw(503, ctx.t('Git subtree workflow service is unavailable', { ns: 'plugin-git-manager' }));
  }
  return plugin.subtreeWorkflowService;
}

export async function subtreeOptions(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const repositoryId = params.repositoryId as number | string;
  if (!repositoryId) ctx.throw(400, 'repositoryId is required');
  const remoteName = validateRemoteName(stringValue(params.remoteName, 'origin') || 'origin');
  const sourceBranch = stringValue(params.sourceBranch);
  if (sourceBranch) validateBranch(sourceBranch);

  const repo = await ctx.db.getRepository('gitRepositories').findOne({ filterByTk: repositoryId });
  if (!repo) ctx.throw(404, 'Repository not found');
  const account = await getRepoAccount(ctx.db, repo);
  if (!account) ctx.throw(400, 'Repository has no Git account configured');
  const localPath = validateLocalPath(stringValue(repo.get('localPath')));
  const repoUrl = stringValue(repo.get('repoUrl'));
  const git = await getGit(ctx, localPath);
  const lockManager = (ctx as Context & { app?: { lockManager?: RepoLockManager } }).app?.lockManager;

  try {
    const data = await withAuth(
      git,
      localPath,
      repoUrl,
      account.pat,
      async () => {
        if (sourceBranch) await assertGitBranchFormat(git, sourceBranch);
        await git.fetch(remoteName, ['--prune']);
        const branchOutput = await git.raw([
          'for-each-ref',
          '--format=%(refname:strip=3)',
          `refs/remotes/${remoteName}`,
        ]);
        const branches = branchOutput
          .split('\n')
          .map((branch) => branch.trim())
          .filter((branch) => branch && branch !== 'HEAD');
        let folders: string[] = [];
        if (sourceBranch) {
          const sourceRef = `refs/remotes/${remoteName}/${sourceBranch}`;
          if (!(await resolveOptionalRef(git, sourceRef))) {
            throw new Error('Source branch was not found on the configured remote');
          }
          const folderOutput = await git.raw(['ls-tree', '-d', '-r', '--name-only', sourceRef]);
          folders = folderOutput
            .split('\n')
            .map((folder) => folder.trim())
            .filter(Boolean);
        }
        return { branches: Array.from(new Set(branches)).sort(), folders };
      },
      account.username,
      remoteName,
      lockManager,
    );
    ctx.body = { success: true, data };
  } catch (error) {
    const status = (error as { status?: number })?.status === 503 ? 503 : 400;
    const safeError = redactError(error);
    ctx.throw(status, ctx.t(safeError.message, { ns: 'plugin-git-manager' }));
  }
  await next();
}

export async function subtreePreview(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const configId = params.configId as number | string;
  if (!configId) ctx.throw(400, 'configId is required');
  let loaded: Awaited<ReturnType<typeof loadSubtreeConfigAndRepository>>;
  try {
    loaded = await loadSubtreeConfigAndRepository(ctx.db, configId);
  } catch (error) {
    const status = (error as { status?: number })?.status || 400;
    const message = error instanceof Error ? error.message : String(error);
    return ctx.throw(status, ctx.t(message, { ns: 'plugin-git-manager' }));
  }
  const { config, repo, account } = loaded;
  const localPath = validateLocalPath(stringValue(repo.get('localPath')));
  const repoUrl = stringValue(repo.get('repoUrl'));
  const git = await getGit(ctx, localPath);
  const lockManager = (ctx as Context & { app?: { lockManager?: RepoLockManager } }).app?.lockManager;

  try {
    const preview = await withAuth(
      git,
      localPath,
      repoUrl,
      account.pat,
      () => createPreview(git, config),
      account.username,
      config.remoteName,
      lockManager,
    );
    ctx.body = { success: true, data: preview };
  } catch (error) {
    const status = (error as { status?: number })?.status === 503 ? 503 : 400;
    const safeError = redactError(error);
    ctx.throw(status, ctx.t(safeError.message, { ns: 'plugin-git-manager' }));
  }
  await next();
}

/**
 * Enqueues a subtree synchronization run into the managed NocoBase Workflow queue
 * (`git-subtree-sync` or `git-subtree-sync-approval`) and returns immediately.
 */
export async function subtreeRun(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  let policy: SubtreePolicy;
  try {
    policy = validateSubtreePolicy(params.policy);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return ctx.throw(400, ctx.t(message, { ns: 'plugin-git-manager' }));
  }
  const runParams: RunParams = {
    configId: params.configId as number | string,
    policy,
    push: booleanValue(params.push, true),
    expectedTargetSha: stringValue(params.expectedTargetSha) || undefined,
  };
  if (!runParams.configId) ctx.throw(400, 'configId is required');
  if (runParams.policy === 'replace' && ctx.action.actionName !== 'subtreeReplace') {
    ctx.throw(403, ctx.t('Replace policy requires the destructive subtree permission', { ns: 'plugin-git-manager' }));
  }

  const service = getSubtreeWorkflowService(ctx);
  const actorId = ctx.state?.currentUser?.id as number | string | undefined;

  try {
    const queued = await service.enqueueRun({
      configId: runParams.configId,
      policy: runParams.policy,
      push: runParams.push,
      expectedTargetSha: runParams.expectedTargetSha,
      triggeredById: actorId ?? null,
    });
    ctx.body = {
      success: true,
      data: queued,
    };
  } catch (error) {
    const status = (error as { status?: number })?.status || 400;
    const safeError = redactError(error);
    ctx.throw(status, ctx.t(safeError.message, { ns: 'plugin-git-manager' }));
  }
  await next();
}

export async function subtreeCancelRun(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const runId = params.runId as number | string;
  if (!runId) ctx.throw(400, 'runId is required');
  const actorId = ctx.state?.currentUser?.id as number | string | undefined;
  if (actorId == null) ctx.throw(403, ctx.t('Permission denied', { ns: 'plugin-git-manager' }));

  const service = getSubtreeWorkflowService(ctx);
  try {
    await service.cancelRun(runId, actorId);
    ctx.body = { success: true, data: { runId, status: 'canceled' } };
  } catch (error) {
    const status = (error as { status?: number })?.status || 400;
    const safeError = redactError(error);
    ctx.throw(status, ctx.t(safeError.message, { ns: 'plugin-git-manager' }));
  }
  await next();
}

export async function subtreeApprovals(ctx: Context, next: () => Promise<void>) {
  const service = getSubtreeWorkflowService(ctx);
  const params = getEffectiveActionParams(ctx);
  const status = typeof params.status === 'string' ? params.status : '';
  const workflowKey = typeof params.workflowKey === 'string' ? params.workflowKey : undefined;
  const configId =
    typeof params.configId === 'number' || typeof params.configId === 'string' ? params.configId : undefined;
  const allRows = await service.listApprovals(ctx, { status, workflowKey, configId });
  const page = Math.max(1, Number(params.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(params.pageSize) || 20));
  const start = (page - 1) * pageSize;
  ctx.body = {
    rows: allRows.slice(start, start + pageSize),
    count: allRows.length,
    page,
    pageSize,
    totalPage: Math.ceil(allRows.length / pageSize),
  };
  await next();
}

export async function subtreeApproval(ctx: Context, next: () => Promise<void>) {
  const service = getSubtreeWorkflowService(ctx);
  const params = getEffectiveActionParams(ctx);
  const taskId = params.filterByTk ?? params.id;
  if (typeof taskId !== 'number' && typeof taskId !== 'string') {
    ctx.throw(400, ctx.t('Subtree approval task is unavailable', { ns: 'plugin-git-manager' }));
  }
  const detail = await service.getApprovalDetail(ctx, taskId, { includeCompleted: true });
  if (!detail) {
    ctx.throw(404, ctx.t('Subtree approval task is unavailable', { ns: 'plugin-git-manager' }));
  }
  ctx.body = detail;
  await next();
}
