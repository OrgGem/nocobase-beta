/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { execFile } from 'node:child_process';
import { URL } from 'node:url';
import { promisify } from 'node:util';
import type { Context } from '@nocobase/actions';
import type Application from '@nocobase/server';
import type { GitBranchSummary, GitRepositorySummary, ID } from '../../shared/types';
import { decryptIfNeeded } from '../instructions/helpers';
import { PortainerApiError } from './PortainerClient';

const execFileAsync = promisify(execFile);
const GIT_HTTP_TIMEOUT_MS = 20_000;

function createTimeoutSignal(
  externalSignal?: AbortSignal,
  timeoutMs = GIT_HTTP_TIMEOUT_MS,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Git remote request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface RemoteBranchHead {
  sha: string;
  message?: string | null;
}

interface ResolvedGitRepoCredentials {
  id: number;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  provider: string;
  apiOrigin: string;
  projectPath: string;
  username: string;
  pat: string;
}

function redactSecret(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed) {
      out = out.split(trimmed).join('***');
    }
  }
  return out;
}

function parseRepositoryUrl(rawUrl: string): { url: URL; projectPath: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new PortainerApiError('Invalid Git repository URL', { code: 'INVALID_PARAM', status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PortainerApiError('Git repository URL must use http or https', { code: 'INVALID_PARAM', status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw new PortainerApiError('Git repository URL must not embed credentials', {
      code: 'INVALID_PARAM',
      status: 400,
    });
  }
  const projectPath = parsed.pathname.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!projectPath) {
    throw new PortainerApiError('Cannot extract project path from Git repository URL', {
      code: 'INVALID_PARAM',
      status: 400,
    });
  }
  return { url: parsed, projectPath };
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

export function normalizeBranchName(rawBranch: string): string {
  const trimmed = String(rawBranch ?? '')
    .trim()
    .replace(/^refs\/heads\//, '');
  if (
    !trimmed ||
    trimmed.length > 255 ||
    hasAsciiControlChar(trimmed) ||
    /[\s~^:?*[\\]/.test(trimmed) ||
    trimmed.includes('..')
  ) {
    throw new PortainerApiError('Invalid Git branch name', { code: 'INVALID_PARAM', status: 400 });
  }
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scopeMatchesRepository(filter: unknown, repositoryId: ID): boolean | undefined {
  if (filter == null) {
    return true;
  }
  if (!isPlainRecord(filter)) {
    return undefined;
  }
  const keys = Object.keys(filter);
  if (keys.length === 0) {
    return true;
  }
  const operator = keys.find((key) => key === '$and' || key === '$or');
  if (operator) {
    const clauses = filter[operator];
    if (keys.length !== 1 || !Array.isArray(clauses)) {
      return undefined;
    }
    const branches = clauses.map((branch: unknown) => scopeMatchesRepository(branch, repositoryId));
    if (branches.some((branch) => branch === undefined)) {
      return undefined;
    }
    return operator === '$and' ? branches.every(Boolean) : branches.some(Boolean);
  }
  if (keys.length !== 1 || !('id' in filter)) {
    return undefined;
  }
  const match = (candidate: unknown) => String(candidate) === String(repositoryId);
  const condition = filter.id;
  if (typeof condition === 'string' || typeof condition === 'number') {
    return match(condition);
  }
  if (!isPlainRecord(condition) || Object.keys(condition).length !== 1) {
    return undefined;
  }
  if (typeof condition.$eq === 'string' || typeof condition.$eq === 'number') {
    return match(condition.$eq);
  }
  if (
    Array.isArray(condition.$in) &&
    condition.$in.every((item) => typeof item === 'string' || typeof item === 'number')
  ) {
    return condition.$in.some(match);
  }
  return undefined;
}

export function scopeAllowsRepository(filter: unknown, repositoryId: ID): boolean {
  return scopeMatchesRepository(filter, repositoryId) === true;
}

export async function canUserAccessGitRepository(ctx: Context, repositoryId: ID): Promise<boolean> {
  const userId = ctx.state?.currentUser?.id;
  const roles = ctx.state?.currentRoles;
  if (!userId || !Array.isArray(roles)) {
    return false;
  }
  if (roles.includes('root')) {
    return true;
  }
  const acl = ctx.app.acl;
  for (const role of roles) {
    if (typeof role !== 'string') continue;
    const aclRole = acl.getRole?.(role);
    const gitFilePerm = await acl.can({ role, resource: 'gitManager', action: 'fileContent' });
    const gitBranchPerm = await acl.can({ role, resource: 'gitManager', action: 'branches' });
    if (gitFilePerm || gitBranchPerm || aclRole?.getResource?.('gitManager')) {
      if (gitFilePerm && scopeAllowsRepository(gitFilePerm.params?.filter, repositoryId)) {
        return true;
      }
      if (gitBranchPerm && scopeAllowsRepository(gitBranchPerm.params?.filter, repositoryId)) {
        return true;
      }
      continue;
    }
    const repoPerm = await acl.can({ role, resource: 'gitRepositories', action: 'list' });
    if (repoPerm && scopeAllowsRepository(repoPerm.params?.filter, repositoryId)) {
      return true;
    }
  }
  return false;
}

export async function listAccessibleGitRepositories(app: Application, ctx?: Context): Promise<GitRepositorySummary[]> {
  if (!app.db.getCollection('gitRepositories')) {
    return [];
  }
  const rows = await app.db.getRepository('gitRepositories').find({
    sort: ['id'],
  });

  const accountsById = new Map<string, string>();
  if (app.db.getCollection('gitAccounts')) {
    const accounts = await app.db.getRepository('gitAccounts').find({ fields: ['id', 'provider'] });
    for (const acc of accounts) {
      accountsById.set(String(acc.get('id')), String(acc.get('provider') ?? 'gitlab'));
    }
  }

  const summaries: GitRepositorySummary[] = [];
  for (const row of rows) {
    const id = Number(row.get('id'));
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (ctx && !(await canUserAccessGitRepository(ctx, id))) {
      continue;
    }
    const accountId = row.get('gitAccountId');
    summaries.push({
      id,
      name: String(row.get('name') ?? `Repository #${id}`),
      repoUrl: String(row.get('repoUrl') ?? ''),
      defaultBranch: String(row.get('defaultBranch') ?? 'main') || 'main',
      provider: accountId != null ? accountsById.get(String(accountId)) : undefined,
    });
  }
  return summaries;
}

async function resolveGitRepoCredentials(app: Application, repositoryId: ID): Promise<ResolvedGitRepoCredentials> {
  if (!app.db.getCollection('gitRepositories')) {
    throw new PortainerApiError('Git Manager plugin is not active', { code: 'NO_GIT_MANAGER', status: 400 });
  }
  const numId = Number(repositoryId);
  if (!Number.isSafeInteger(numId) || numId <= 0) {
    throw new PortainerApiError('Invalid Git repository ID', { code: 'INVALID_PARAM', status: 400 });
  }
  const repo = await app.db.getRepository('gitRepositories').findOne({ filterByTk: numId });
  if (!repo) {
    throw new PortainerApiError(`Git repository #${numId} was not found`, { code: 'NOT_FOUND', status: 404 });
  }

  const repoUrl = String(repo.get('repoUrl') ?? '').trim();
  const { url, projectPath } = parseRepositoryUrl(repoUrl);
  const defaultBranch = String(repo.get('defaultBranch') ?? 'main').trim() || 'main';

  let provider = url.hostname === 'github.com' ? 'github' : 'gitlab';
  let username = 'oauth2';
  let pat = '';
  let apiOrigin = `${url.protocol}//${url.host}`;

  const accountId = repo.get('gitAccountId');
  if ((typeof accountId === 'number' || typeof accountId === 'string') && app.db.getCollection('gitAccounts')) {
    const account = await app.db.getRepository('gitAccounts').findOne({ filterByTk: accountId });
    if (account) {
      const accProvider = String(account.get('provider') ?? '').trim();
      if (accProvider) {
        provider = accProvider;
      }
      username = String(account.get('username') ?? '').trim() || 'oauth2';
      pat = await decryptIfNeeded(app, account.get('pat'));
      const rawBaseUrl = String(account.get('baseUrl') ?? '').trim();
      if (rawBaseUrl) {
        const parsedBase = new URL(rawBaseUrl);
        if (parsedBase.host !== url.host && !(provider === 'github' && url.hostname === 'github.com')) {
          throw new PortainerApiError('Git repository host does not match configured Git account base URL', {
            code: 'INVALID_PARAM',
            status: 400,
          });
        }
        apiOrigin = `${parsedBase.protocol}//${parsedBase.host}`;
      }
    }
  }

  return {
    id: numId,
    name: String(repo.get('name') ?? `Repository #${numId}`),
    repoUrl,
    defaultBranch,
    provider,
    apiOrigin,
    projectPath,
    username,
    pat,
  };
}

async function lsRemoteHeads(
  creds: ResolvedGitRepoCredentials,
  branchFilter?: string,
  signal?: AbortSignal,
): Promise<Array<{ branch: string; sha: string }>> {
  const authToken = Buffer.from(`${creds.username}:${creds.pat}`).toString('base64');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
  };
  if (creds.pat) {
    env.GIT_CONFIG_COUNT = '2';
    env.GIT_CONFIG_KEY_0 = `http.${new URL(creds.repoUrl).toString()}.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${authToken}`;
    env.GIT_CONFIG_KEY_1 = 'credential.helper';
    env.GIT_CONFIG_VALUE_1 = '';
  }

  const args = ['ls-remote', '--heads', creds.repoUrl];
  if (branchFilter) {
    args.push(`refs/heads/${branchFilter}`);
  }

  try {
    const { stdout } = await execFileAsync('git', args, {
      env,
      timeout: 20_000,
      signal,
    });
    const out: Array<{ branch: string; sha: string }> = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^([0-9a-f]{40})\s+refs\/heads\/(.+)$/i.exec(line.trim());
      if (match) {
        out.push({ sha: match[1].toLowerCase(), branch: match[2] });
      }
    }
    return out;
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new PortainerApiError(redactSecret(rawMsg, [creds.pat, authToken]), {
      code: 'GIT_REMOTE_ERROR',
      status: 502,
    });
  }
}

export async function fetchRemoteBranchHead(
  app: Application,
  repositoryId: ID,
  rawBranch: string,
  signal?: AbortSignal,
): Promise<RemoteBranchHead> {
  const branch = normalizeBranchName(rawBranch);
  const creds = await resolveGitRepoCredentials(app, repositoryId);
  const isGitHub = creds.provider === 'github' || new URL(creds.repoUrl).hostname === 'github.com';

  try {
    if (isGitHub) {
      const ghApiBase =
        new URL(creds.repoUrl).hostname === 'github.com' ? 'https://api.github.com' : `${creds.apiOrigin}/api/v3`;
      const headers: Record<string, string> = { Accept: 'application/vnd.github.v3+json' };
      if (creds.pat) {
        headers.Authorization = `Bearer ${creds.pat}`;
      }
      const reqTimeout = createTimeoutSignal(signal);
      let res: Response;
      try {
        res = await fetch(`${ghApiBase}/repos/${creds.projectPath}/commits/${encodeURIComponent(branch)}`, {
          headers,
          redirect: 'error',
          signal: reqTimeout.signal,
        });
      } finally {
        reqTimeout.cleanup();
      }
      if (res.status === 404 || res.status === 422) {
        throw new PortainerApiError(`Branch "${branch}" was not found in repository "${creds.name}"`, {
          code: 'BRANCH_NOT_FOUND',
          status: 404,
        });
      }
      if (!res.ok) {
        throw new Error(`GitHub API returned ${res.status}`);
      }
      const body = (await res.json()) as { sha?: string; commit?: { message?: string } };
      if (typeof body.sha === 'string' && /^[0-9a-f]{40}$/i.test(body.sha)) {
        return {
          sha: body.sha.toLowerCase(),
          message: typeof body.commit?.message === 'string' ? body.commit.message.split(/\r?\n/)[0] : null,
        };
      }
    } else {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (creds.pat) {
        headers['PRIVATE-TOKEN'] = creds.pat;
      }
      const encodedProject = encodeURIComponent(creds.projectPath);
      const reqTimeout = createTimeoutSignal(signal);
      let res: Response;
      try {
        res = await fetch(
          `${creds.apiOrigin}/api/v4/projects/${encodedProject}/repository/branches/${encodeURIComponent(branch)}`,
          {
            headers,
            redirect: 'error',
            signal: reqTimeout.signal,
          },
        );
      } finally {
        reqTimeout.cleanup();
      }
      if (res.status === 404) {
        throw new PortainerApiError(`Branch "${branch}" was not found in repository "${creds.name}"`, {
          code: 'BRANCH_NOT_FOUND',
          status: 404,
        });
      }
      if (!res.ok) {
        throw new Error(`GitLab API returned ${res.status}`);
      }
      const body = (await res.json()) as { commit?: { id?: string; title?: string; message?: string } };
      const sha = body.commit?.id;
      if (typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha)) {
        return {
          sha: sha.toLowerCase(),
          message: body.commit?.title ?? body.commit?.message?.split(/\r?\n/)[0] ?? null,
        };
      }
    }
  } catch (error) {
    if (error instanceof PortainerApiError && error.code === 'BRANCH_NOT_FOUND') {
      throw error;
    }
    if (signal?.aborted) {
      throw error;
    }
    const heads = await lsRemoteHeads(creds, branch, signal);
    if (heads.length > 0) {
      return { sha: heads[0].sha, message: null };
    }
    if (error instanceof PortainerApiError) {
      throw error;
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new PortainerApiError(redactSecret(rawMsg, [creds.pat]), { code: 'GIT_REMOTE_ERROR', status: 502 });
  }

  throw new PortainerApiError(`Could not resolve HEAD SHA for branch "${branch}"`, {
    code: 'GIT_REMOTE_ERROR',
    status: 502,
  });
}

export async function listRemoteBranches(
  app: Application,
  repositoryId: ID,
  signal?: AbortSignal,
): Promise<GitBranchSummary[]> {
  const creds = await resolveGitRepoCredentials(app, repositoryId);
  const isGitHub = creds.provider === 'github' || new URL(creds.repoUrl).hostname === 'github.com';

  try {
    if (isGitHub) {
      const ghApiBase =
        new URL(creds.repoUrl).hostname === 'github.com' ? 'https://api.github.com' : `${creds.apiOrigin}/api/v3`;
      const headers: Record<string, string> = { Accept: 'application/vnd.github.v3+json' };
      if (creds.pat) {
        headers.Authorization = `Bearer ${creds.pat}`;
      }
      const reqTimeout = createTimeoutSignal(signal);
      let res: Response;
      try {
        res = await fetch(`${ghApiBase}/repos/${creds.projectPath}/branches?per_page=100`, {
          headers,
          redirect: 'error',
          signal: reqTimeout.signal,
        });
      } finally {
        reqTimeout.cleanup();
      }
      if (!res.ok) {
        throw new Error(`GitHub API returned ${res.status}`);
      }
      const items = (await res.json()) as Array<{ name?: string; commit?: { sha?: string } }>;
      if (Array.isArray(items)) {
        return items
          .filter((item) => typeof item.name === 'string' && item.name.length > 0)
          .map((item) => ({
            name: String(item.name),
            sha: typeof item.commit?.sha === 'string' ? item.commit.sha : undefined,
            isDefault: item.name === creds.defaultBranch,
          }));
      }
    } else {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (creds.pat) {
        headers['PRIVATE-TOKEN'] = creds.pat;
      }
      const encodedProject = encodeURIComponent(creds.projectPath);
      const reqTimeout = createTimeoutSignal(signal);
      let res: Response;
      try {
        res = await fetch(`${creds.apiOrigin}/api/v4/projects/${encodedProject}/repository/branches?per_page=100`, {
          headers,
          redirect: 'error',
          signal: reqTimeout.signal,
        });
      } finally {
        reqTimeout.cleanup();
      }
      if (!res.ok) {
        throw new Error(`GitLab API returned ${res.status}`);
      }
      const items = (await res.json()) as Array<{ name?: string; default?: boolean; commit?: { id?: string } }>;
      if (Array.isArray(items)) {
        return items
          .filter((item) => typeof item.name === 'string' && item.name.length > 0)
          .map((item) => ({
            name: String(item.name),
            sha: typeof item.commit?.id === 'string' ? item.commit.id : undefined,
            isDefault: Boolean(item.default) || item.name === creds.defaultBranch,
          }));
      }
    }
  } catch {
    const heads = await lsRemoteHeads(creds, undefined, signal);
    return heads.map((h) => ({
      name: h.branch,
      sha: h.sha,
      isDefault: h.branch === creds.defaultBranch,
    }));
  }

  return [{ name: creds.defaultBranch, isDefault: true }];
}
