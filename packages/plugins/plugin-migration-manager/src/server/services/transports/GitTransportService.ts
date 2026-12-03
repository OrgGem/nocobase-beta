/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Application } from '@nocobase/server';
import { BUNDLE_VERSION, GIT_LAYOUTS, MAX_BUNDLE_BYTES } from '../../../shared/constants';
import type {
  CollectionBundle,
  EntityId,
  FlowModelBundle,
  GitTransportTarget,
  MigrationBundle,
  RouteBundle,
  TransportArtifactMeta,
  UiSchemaBundle,
  WorkflowBundle,
} from '../../../shared/types';
import {
  canonicalJsonStringify,
  sanitizeArchiveFilename,
  sanitizeRelativePath,
  validateGitRef,
} from '../../../shared/validators';
import { parseBundleBuffer } from './LocalTransportService';

const GIT_TIMEOUT_MS = 60_000;
const REPO_LOCK_TTL_MS = 5 * 60 * 1000;

export interface GitRepositoryOption {
  id: EntityId;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  status: string;
  hasLocalClone: boolean;
}

interface LockManagerLike {
  runExclusive?: <T>(key: string, fn: () => Promise<T>, ttl?: number) => Promise<T>;
}

const localMutexMap = new Map<string, Promise<void>>();

async function withGitRepoLock<T>(app: Application, localPath: string, fn: () => Promise<T>): Promise<T> {
  const runInProcess = async () => {
    const prev = localMutexMap.get(localPath) || Promise.resolve();
    let release = () => {};
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitPrev = prev.then(() => undefined);
    localMutexMap.set(localPath, next);
    await waitPrev;
    try {
      return await fn();
    } finally {
      release();
      if (localMutexMap.get(localPath) === next) {
        localMutexMap.delete(localPath);
      }
    }
  };

  const lockManager = (app as unknown as { lockManager?: LockManagerLike }).lockManager;
  if (lockManager?.runExclusive) {
    const lockKey = `git-repo:${crypto.createHash('sha256').update(localPath).digest('hex')}`;
    return await lockManager.runExclusive(lockKey, runInProcess, REPO_LOCK_TTL_MS);
  }
  return await runInProcess();
}

function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('***');
    }
  }
  return out;
}

function runGit(
  cwd: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    maxBytes?: number;
    timeoutMs?: number;
    secrets?: string[];
  } = {},
): Promise<Buffer> {
  const maxBytes = options.maxBytes ?? MAX_BUNDLE_BYTES;
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const secrets = options.secrets ?? [];
  const gitBin = process.env.GIT_BINARY_PATH || 'git';

  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(gitBin, ['-C', cwd, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ...(options.env || {}),
      },
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutLen = 0;
    let stderrStr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error('Git command timed out'));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutLen += chunk.length;
      if (stdoutLen > maxBytes && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill();
        reject(new Error(`Git output exceeded limit (${maxBytes} bytes)`));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrStr.length < 32 * 1024) {
        stderrStr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(redactSecrets(err.message, secrets)));
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const cleanErr = redactSecrets(stderrStr.trim() || `git exited with code ${String(code)}`, secrets);
        reject(new Error(cleanErr));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });
  });
}

function safeFileSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || fallback;
}

export function decomposeBundleToFiles(bundle: MigrationBundle): Map<string, string> {
  const files = new Map<string, string>();
  const collections = (bundle.collections || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const workflows = (bundle.workflows || [])
    .slice()
    .sort((a, b) => String(a.key || a.title).localeCompare(String(b.key || b.title)));
  const flowModels = (bundle.flowModels || []).slice().sort((a, b) => a.rootUid.localeCompare(b.rootUid));
  const uiSchemas = (bundle.uiSchemas || []).slice().sort((a, b) => a.rootUid.localeCompare(b.rootUid));
  const desktopRoutes = bundle.desktopRoutes || [];

  const manifestEntries: {
    collections: string[];
    workflows: string[];
    flowModels: string[];
    uiSchemas: string[];
    routesFile: string | null;
  } = {
    collections: [],
    workflows: [],
    flowModels: [],
    uiSchemas: [],
    routesFile: desktopRoutes.length > 0 ? 'routes/desktop-routes.json' : null,
  };

  for (const col of collections) {
    const rel = `collections/${safeFileSegment(col.name, 'collection')}.json`;
    files.set(rel, canonicalJsonStringify(col));
    manifestEntries.collections.push(rel);
  }

  workflows.forEach((wf, idx) => {
    const keyPart = safeFileSegment(String(wf.key || wf.title || `workflow_${idx + 1}`), `workflow_${idx + 1}`);
    const rel = `workflows/${keyPart}.json`;
    files.set(rel, canonicalJsonStringify(wf));
    manifestEntries.workflows.push(rel);
  });

  for (const fm of flowModels) {
    const rel = `flow-models/${safeFileSegment(fm.rootUid, 'model')}.json`;
    files.set(rel, canonicalJsonStringify(fm));
    manifestEntries.flowModels.push(rel);
  }

  for (const ui of uiSchemas) {
    const rel = `ui-schemas/${safeFileSegment(ui.rootUid, 'schema')}.json`;
    files.set(rel, canonicalJsonStringify(ui));
    manifestEntries.uiSchemas.push(rel);
  }

  if (desktopRoutes.length > 0) {
    files.set('routes/desktop-routes.json', canonicalJsonStringify(desktopRoutes));
  }

  files.set(
    'manifest.json',
    canonicalJsonStringify({
      bundleVersion: bundle.bundleVersion ?? BUNDLE_VERSION,
      version: bundle.version ?? '2.x',
      exportDate: bundle.exportDate ?? new Date().toISOString(),
      sha256: bundle.sha256 ?? null,
      files: manifestEntries,
    }),
  );

  return files;
}

export function reassembleBundleFromFiles(files: Map<string, string>): MigrationBundle {
  const manifestRaw = files.get('manifest.json');
  if (!manifestRaw) {
    throw new Error('manifest.json is missing from structured Git migration directory');
  }
  const manifest = JSON.parse(manifestRaw) as {
    bundleVersion?: number;
    version?: string;
    exportDate?: string;
    sha256?: string;
    files?: {
      collections?: string[];
      workflows?: string[];
      flowModels?: string[];
      uiSchemas?: string[];
      routesFile?: string | null;
    };
  };

  const readList = <T>(paths: string[] | undefined): T[] => {
    const out: T[] = [];
    for (const p of paths || []) {
      const content = files.get(p);
      if (!content) {
        throw new Error(`Referenced migration file "${p}" is missing in Git directory`);
      }
      out.push(JSON.parse(content) as T);
    }
    return out;
  };

  const routesContent = manifest.files?.routesFile ? files.get(manifest.files.routesFile) : undefined;

  return {
    bundleVersion: manifest.bundleVersion ?? BUNDLE_VERSION,
    version: manifest.version ?? '2.x',
    exportDate: manifest.exportDate,
    sha256: manifest.sha256,
    collections: readList<CollectionBundle>(manifest.files?.collections),
    workflows: readList<WorkflowBundle>(manifest.files?.workflows),
    flowModels: readList<FlowModelBundle>(manifest.files?.flowModels),
    uiSchemas: readList<UiSchemaBundle>(manifest.files?.uiSchemas),
    desktopRoutes: routesContent ? (JSON.parse(routesContent) as RouteBundle[]) : [],
  };
}

function toPlain(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {};
  const r = row as { toJSON?: () => Record<string, unknown>; get?: () => unknown };
  if (typeof r.toJSON === 'function') return r.toJSON();
  if (typeof r.get === 'function') {
    const v = r.get();
    if (v && typeof v === 'object') return { ...(v as Record<string, unknown>) };
  }
  return { ...(row as Record<string, unknown>) };
}

function resolveRepoLocalPath(rawLocalPath: string): string | null {
  const trimmed = rawLocalPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return null;
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  const gitBase = path.resolve(process.env.GIT_REPOS_BASE_PATH || path.join(process.cwd(), 'storage', 'git-repos'));
  const resolved = path.resolve(gitBase, trimmed);
  const rel = path.relative(gitBase, resolved);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

export class GitTransportService {
  constructor(private readonly app: Application) {}

  private async getRepositoryRecord(repositoryId: EntityId): Promise<{
    id: EntityId;
    name: string;
    repoUrl: string;
    localPath: string;
    defaultBranch: string;
    gitAccountId: EntityId | null;
  }> {
    let repoCollection;
    try {
      repoCollection = this.app.db.getRepository('gitRepositories');
    } catch {
      throw new Error('Git Manager plugin (gitRepositories) is not installed or enabled');
    }
    const row = await repoCollection.findOne({ filterByTk: repositoryId });
    if (!row) {
      throw new Error(`Git repository "${String(repositoryId)}" was not found`);
    }
    const plain = toPlain(row);
    const resolvedLocalPath = resolveRepoLocalPath(String(plain.localPath || ''));
    if (!resolvedLocalPath) {
      throw new Error(`Git repository "${String(plain.name || repositoryId)}" does not have a valid local clone path`);
    }
    return {
      id: plain.id as EntityId,
      name: String(plain.name || repositoryId),
      repoUrl: String(plain.repoUrl || ''),
      localPath: resolvedLocalPath,
      defaultBranch: String(plain.defaultBranch || 'main'),
      gitAccountId: (plain.gitAccountId as EntityId | null | undefined) ?? null,
    };
  }

  private async withGitAuthEnv<T>(
    gitAccountId: EntityId | null,
    fn: (env: NodeJS.ProcessEnv, secrets: string[]) => Promise<T>,
  ): Promise<T> {
    if (gitAccountId == null) {
      return await fn({}, []);
    }
    let accountRow = null;
    try {
      accountRow = await this.app.db.getRepository('gitAccounts').findOne({ filterByTk: gitAccountId });
    } catch {
      accountRow = null;
    }
    if (!accountRow) {
      return await fn({}, []);
    }
    const plain = toPlain(accountRow);
    const pat = String(plain.pat || '').trim();
    const username = String(plain.username || 'oauth2').trim() || 'oauth2';
    if (!pat) {
      return await fn({}, []);
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nb-mig-askpass-'));
    const isWin = process.platform === 'win32';
    const scriptPath = path.join(tmpDir, isWin ? 'askpass.cmd' : 'askpass.sh');
    if (isWin) {
      const cmdBody = [
        '@echo off',
        'echo %~1 | findstr /I "username" >nul',
        'if %ERRORLEVEL%==0 (echo %NB_GIT_USERNAME%) else (echo %NB_GIT_PAT%)',
      ].join('\r\n');
      await fsp.writeFile(scriptPath, cmdBody, { mode: 0o700 });
    } else {
      const shBody = [
        '#!/bin/sh',
        'case "$1" in',
        '  *Username*|*username*) printf "%s\\n" "$NB_GIT_USERNAME" ;;',
        '  *) printf "%s\\n" "$NB_GIT_PAT" ;;',
        'esac',
      ].join('\n');
      await fsp.writeFile(scriptPath, shBody, { mode: 0o700 });
    }

    try {
      return await fn(
        {
          GIT_ASKPASS: scriptPath,
          NB_GIT_USERNAME: username,
          NB_GIT_PAT: pat,
        },
        [pat],
      );
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async listRepositories(): Promise<GitRepositoryOption[]> {
    try {
      const repo = this.app.db.getRepository('gitRepositories');
      const rows = await repo.find({ sort: ['id'] });
      return (rows || []).map((row) => {
        const plain = toPlain(row);
        const resolvedLocalPath = resolveRepoLocalPath(String(plain.localPath || ''));
        return {
          id: plain.id as EntityId,
          name: String(plain.name || plain.id),
          repoUrl: String(plain.repoUrl || ''),
          defaultBranch: String(plain.defaultBranch || 'main'),
          status: String(plain.status || 'unknown'),
          hasLocalClone: Boolean(resolvedLocalPath && fs.existsSync(path.join(resolvedLocalPath, '.git'))),
        };
      });
    } catch {
      return [];
    }
  }

  async listRefs(repositoryId: EntityId): Promise<{ branches: string[]; tags: string[]; defaultBranch: string }> {
    const repo = await this.getRepositoryRecord(repositoryId);
    if (!fs.existsSync(path.join(repo.localPath, '.git'))) {
      return { branches: [repo.defaultBranch], tags: [], defaultBranch: repo.defaultBranch };
    }
    const out = await runGit(repo.localPath, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes/origin',
      'refs/tags',
    ]);
    const lines = out
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const branchSet = new Set<string>();
    const tags: string[] = [];
    for (const ref of lines) {
      if (ref.startsWith('refs/heads/')) {
        branchSet.add(ref.slice('refs/heads/'.length));
      } else if (ref.startsWith('refs/remotes/origin/') && ref !== 'refs/remotes/origin/HEAD') {
        branchSet.add(ref.slice('refs/remotes/origin/'.length));
      } else if (ref.startsWith('refs/tags/')) {
        tags.push(ref.slice('refs/tags/'.length));
      }
    }
    if (branchSet.size === 0) {
      branchSet.add(repo.defaultBranch);
    }
    return {
      branches: Array.from(branchSet).sort(),
      tags: tags.sort(),
      defaultBranch: repo.defaultBranch,
    };
  }

  async saveBundle(bundle: MigrationBundle, target: GitTransportTarget): Promise<TransportArtifactMeta> {
    if (target.repositoryId == null) {
      throw new Error('repositoryId is required for Git export');
    }
    const repo = await this.getRepositoryRecord(target.repositoryId);
    if (!fs.existsSync(path.join(repo.localPath, '.git'))) {
      throw new Error(`Repository "${repo.name}" is not cloned locally yet. Clone it in Git Manager first.`);
    }

    const branch = validateGitRef(target.branch || repo.defaultBranch, 'branch');
    const layout = target.layout || GIT_LAYOUTS.directory;
    const rawTargetPath = sanitizeRelativePath(
      target.targetPath,
      layout === GIT_LAYOUTS.singleFile ? 'migrations/nocobase-migration.json' : 'migrations/nocobase',
    );
    const targetRelPath =
      layout === GIT_LAYOUTS.singleFile && !rawTargetPath.endsWith('.json')
        ? `${rawTargetPath}/${sanitizeArchiveFilename('nocobase-migration.json')}`
        : rawTargetPath;

    return await withGitRepoLock(this.app, repo.localPath, async () => {
      const worktreeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nb-mig-wt-'));
      let worktreeAdded = false;
      try {
        // Resolve base commit if branch or HEAD exists
        let baseCommit: string | null = null;
        for (const candidate of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, 'HEAD']) {
          try {
            const resolved = (await runGit(repo.localPath, ['rev-parse', '--verify', `${candidate}^{commit}`]))
              .toString('utf8')
              .trim();
            if (resolved) {
              baseCommit = resolved;
              break;
            }
          } catch {
            // Try next candidate
          }
        }

        if (baseCommit) {
          await runGit(repo.localPath, ['worktree', 'add', '--detach', worktreeDir, baseCommit]);
          worktreeAdded = true;
        } else {
          await runGit(repo.localPath, ['worktree', 'add', '--orphan', '-b', branch, worktreeDir]);
          worktreeAdded = true;
        }

        const absTarget = path.resolve(worktreeDir, targetRelPath);
        const relCheck = path.relative(worktreeDir, absTarget);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          throw new Error('Target path escapes Git repository root');
        }

        let totalBytes = 0;
        if (layout === GIT_LAYOUTS.singleFile) {
          await fsp.mkdir(path.dirname(absTarget), { recursive: true });
          const content = canonicalJsonStringify(bundle, 2);
          const buf = Buffer.from(content, 'utf8');
          totalBytes = buf.length;
          await fsp.writeFile(absTarget, buf);
        } else {
          // Clean previous directory contents so removed items appear cleanly in Git diff
          await fsp.rm(absTarget, { recursive: true, force: true });
          await fsp.mkdir(absTarget, { recursive: true });
          const fileMap = decomposeBundleToFiles(bundle);
          for (const [relFile, content] of fileMap.entries()) {
            const destFile = path.resolve(absTarget, relFile);
            const subCheck = path.relative(absTarget, destFile);
            if (subCheck.startsWith('..') || path.isAbsolute(subCheck)) {
              throw new Error(`Invalid decomposed path: ${relFile}`);
            }
            await fsp.mkdir(path.dirname(destFile), { recursive: true });
            const buf = Buffer.from(content, 'utf8');
            totalBytes += buf.length;
            await fsp.writeFile(destFile, buf);
          }
        }

        await runGit(worktreeDir, ['add', '-A', '--', targetRelPath]);
        const porcelain = (await runGit(worktreeDir, ['status', '--porcelain', '--', targetRelPath]))
          .toString('utf8')
          .trim();

        let commitSha = baseCommit || '';
        if (porcelain.length > 0) {
          const message =
            (target.commitMessage || '').trim() || `chore(migration): export NocoBase bundle to ${targetRelPath}`;
          await runGit(worktreeDir, [
            '-c',
            'user.name=NocoBase Migration Manager',
            '-c',
            'user.email=migration-manager@nocobase.local',
            'commit',
            '-m',
            message,
          ]);
          commitSha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).toString('utf8').trim();

          // Update local branch pointer safely
          let currentMainHeadRef = '';
          try {
            currentMainHeadRef = (await runGit(repo.localPath, ['symbolic-ref', '-q', 'HEAD'])).toString('utf8').trim();
          } catch {
            currentMainHeadRef = '';
          }

          if (baseCommit) {
            if (currentMainHeadRef === `refs/heads/${branch}`) {
              const mainStatus = (await runGit(repo.localPath, ['status', '--porcelain'])).toString('utf8').trim();
              if (mainStatus.length === 0) {
                await runGit(repo.localPath, ['merge', '--ff-only', commitSha]);
              } else {
                throw new Error(
                  `Repository "${repo.name}" has uncommitted changes on checked-out branch "${branch}". Clean it or export to a dedicated branch.`,
                );
              }
            } else {
              await runGit(repo.localPath, ['update-ref', `refs/heads/${branch}`, commitSha]);
            }
          }
        } else if (!commitSha) {
          commitSha = (await runGit(worktreeDir, ['rev-parse', 'HEAD'])).toString('utf8').trim();
        }

        if (target.push) {
          await this.withGitAuthEnv(repo.gitAccountId, async (env, secrets) => {
            await runGit(repo.localPath, ['push', 'origin', `${commitSha}:refs/heads/${branch}`], {
              env,
              secrets,
              timeoutMs: 120_000,
            });
          });
        }

        return {
          channel: 'git',
          repositoryId: repo.id,
          branch,
          commitSha,
          layout,
          path: targetRelPath,
          sha256: bundle.sha256 || crypto.createHash('sha256').update(canonicalJsonStringify(bundle)).digest('hex'),
          sizeBytes: totalBytes,
          createdAt: new Date().toISOString(),
        };
      } finally {
        if (worktreeAdded) {
          await runGit(repo.localPath, ['worktree', 'remove', '--force', worktreeDir]).catch(() => undefined);
        }
        await fsp.rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  async loadBundle(target: GitTransportTarget): Promise<MigrationBundle> {
    if (target.repositoryId == null) {
      throw new Error('repositoryId is required for Git import');
    }
    const repo = await this.getRepositoryRecord(target.repositoryId);
    if (!fs.existsSync(path.join(repo.localPath, '.git'))) {
      throw new Error(`Repository "${repo.name}" is not cloned locally yet.`);
    }

    if (target.fetchBeforeRead) {
      await withGitRepoLock(this.app, repo.localPath, async () => {
        await this.withGitAuthEnv(repo.gitAccountId, async (env, secrets) => {
          await runGit(repo.localPath, ['fetch', '--prune', 'origin'], { env, secrets, timeoutMs: 120_000 });
        });
      });
    }

    const rawRef = validateGitRef(target.ref || target.branch || repo.defaultBranch, 'git ref');
    const targetRelPath = sanitizeRelativePath(target.targetPath, 'migrations/nocobase');

    let commitSha = '';
    for (const candidate of [rawRef, `refs/heads/${rawRef}`, `refs/remotes/origin/${rawRef}`, `refs/tags/${rawRef}`]) {
      try {
        commitSha = (await runGit(repo.localPath, ['rev-parse', '--verify', `${candidate}^{commit}`]))
          .toString('utf8')
          .trim();
        if (commitSha) break;
      } catch {
        // Try next ref prefix
      }
    }
    if (!commitSha) {
      throw new Error(`Git reference "${rawRef}" was not found in repository "${repo.name}"`);
    }

    const objType = (await runGit(repo.localPath, ['cat-file', '-t', `${commitSha}:${targetRelPath}`]))
      .toString('utf8')
      .trim();

    if (objType === 'blob') {
      const blobBuf = await runGit(repo.localPath, ['show', `${commitSha}:${targetRelPath}`]);
      return parseBundleBuffer(blobBuf);
    }

    if (objType === 'tree') {
      const lsOut = (await runGit(repo.localPath, ['ls-tree', '-r', '-z', `${commitSha}:${targetRelPath}`])).toString(
        'utf8',
      );
      const entries = lsOut.split('\0').filter(Boolean);
      const fileMap = new Map<string, string>();

      for (const line of entries) {
        const tabIdx = line.indexOf('\t');
        if (tabIdx === -1) continue;
        const metaPart = line.slice(0, tabIdx).trim();
        const relFile = line.slice(tabIdx + 1);
        const parts = metaPart.split(/\s+/);
        if (parts[1] !== 'blob') continue;
        const contentBuf = await runGit(repo.localPath, ['show', `${commitSha}:${targetRelPath}/${relFile}`]);
        fileMap.set(relFile, contentBuf.toString('utf8'));
      }
      return reassembleBundleFromFiles(fileMap);
    }

    throw new Error(`Unsupported Git object type "${objType}" at "${targetRelPath}"`);
  }
}
