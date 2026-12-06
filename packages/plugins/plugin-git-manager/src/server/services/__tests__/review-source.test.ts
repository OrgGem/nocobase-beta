// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Database } from '@nocobase/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readMrReviewContext, readPinnedReviewSource, resolveReviewSource } from '../review-source';
import { budgetReviewDiff, collectReviewEvidence } from '../review-evidence';

const projectHead = 'b'.repeat(40);
const projectBase = 'a'.repeat(40);

function record(values: Record<string, unknown>) {
  return { get: (attribute: string) => values[attribute] };
}

describe('pinned Git review source', () => {
  let fixture: string;
  let repositoryPath: string;
  let otherRepositoryPath: string;
  let commitSha: string;
  const originalBase = process.env.GIT_REPOS_BASE_PATH;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'git-review-source-'));
    repositoryPath = join(fixture, 'repository');
    otherRepositoryPath = join(fixture, 'other-repository');
    mkdirSync(repositoryPath);
    mkdirSync(otherRepositoryPath);
    process.env.GIT_REPOS_BASE_PATH = fixture;
    execFileSync('git', ['init', '-b', 'main', repositoryPath], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main', otherRepositoryPath], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.email', 'test@example.invalid'], { stdio: 'ignore' });
    execFileSync('git', ['-C', otherRepositoryPath, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', otherRepositoryPath, 'config', 'user.email', 'test@example.invalid'], {
      stdio: 'ignore',
    });
    writeFileSync(join(repositoryPath, 'reviewed.txt'), 'first revision\n');
    execFileSync('git', ['-C', repositoryPath, 'add', 'reviewed.txt'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'commit', '-m', 'first revision'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'remote', 'add', 'origin', 'https://gitlab.test/team/project.git'], {
      stdio: 'ignore',
    });
    writeFileSync(join(otherRepositoryPath, 'reviewed.txt'), 'other project revision\n');
    execFileSync('git', ['-C', otherRepositoryPath, 'add', 'reviewed.txt'], { stdio: 'ignore' });
    execFileSync('git', ['-C', otherRepositoryPath, 'commit', '-m', 'other project revision'], { stdio: 'ignore' });
    execFileSync('git', ['-C', otherRepositoryPath, 'remote', 'add', 'origin', 'https://gitlab.test/team/other.git'], {
      stdio: 'ignore',
    });
    commitSha = execFileSync('git', ['-C', repositoryPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalBase === undefined) delete process.env.GIT_REPOS_BASE_PATH;
    else process.env.GIT_REPOS_BASE_PATH = originalBase;
    if (fixture) rmSync(fixture, { recursive: true, force: true });
  });

  function createDatabase(provider = 'gitlab') {
    const database = {
      getRepository: vi.fn((name: string) => {
        if (name !== 'gitAccounts') throw new Error(`Unexpected repository ${name}`);
        return {
          findOne: async () =>
            record({
              provider,
              baseUrl: provider === 'github' ? 'https://github.com' : 'https://gitlab.test',
              pat: 'test-only-token',
              username: 'test',
            }),
        };
      }),
    };
    return database as unknown as Database;
  }

  function createRepository(id: number, repoUrl: string, localPath = 'repository') {
    return record({ id, repoUrl, gitAccountId: 1, localPath, defaultBranch: 'main' });
  }

  function mockProject(projectId: number, webUrl = 'https://gitlab.test/team/project') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const isSeparateProject = String(input).includes('team%2Fother');
        const body = isSeparateProject
          ? { id: projectId + 1, web_url: 'https://gitlab.test/team/other' }
          : { id: projectId, web_url: webUrl };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
  }

  it('maps repository URL aliases to the provider canonical project identity', async () => {
    mockProject(71);
    const database = createDatabase();
    const aliases = await Promise.all([
      resolveReviewSource(database, createRepository(1, 'https://gitlab.test/team/project.git'), {
        targetType: 'commit',
        commitSha,
      }),
      resolveReviewSource(database, createRepository(2, 'https://gitlab.test/team/project'), {
        targetType: 'commit',
        commitSha,
      }),
    ]);
    const otherCommit = execFileSync('git', ['-C', otherRepositoryPath, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    const separateProject = await resolveReviewSource(
      database,
      createRepository(3, 'https://gitlab.test/team/other', 'other-repository'),
      { targetType: 'commit', commitSha: otherCommit },
    );

    expect(aliases[0].projectKey).toBe(aliases[1].projectKey);
    expect(aliases[0].projectKey).not.toBe(separateProject.projectKey);
    expect(aliases.map((source) => source.headSha)).toEqual([commitSha, commitSha]);
  });

  it('rejects a configured repository whose local checkout origin belongs to another project', async () => {
    mockProject(71);

    await expect(
      resolveReviewSource(
        createDatabase(),
        createRepository(1, 'https://gitlab.test/team/project.git', 'other-repository'),
        { targetType: 'commit', commitSha },
      ),
    ).rejects.toThrow('Checkout origin does not match the configured project');
  });

  it('pins a merge request to its resolved head and base commits', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('/merge_requests/9')
        ? { sha: projectHead, diff_refs: { base_sha: projectBase }, source_branch: 'feature/review' }
        : { id: 71, web_url: 'https://gitlab.test/team/project' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const source = await resolveReviewSource(
      createDatabase(),
      createRepository(1, 'https://gitlab.test/team/project.git'),
      {
        targetType: 'mr',
        mrIid: 9,
        headSha: projectHead,
      },
    );

    expect(source).toMatchObject({
      targetType: 'mr',
      mrIid: 9,
      branch: 'feature/review',
      headSha: projectHead,
      baseSha: projectBase,
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
      'https://gitlab.test/api/v4/projects/team%2Fproject/merge_requests/9',
    );
  });

  it('rejects a changed merge-request head at admission', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        const body = url.includes('/merge_requests/9')
          ? { sha: projectHead, diff_refs: { base_sha: projectBase }, source_branch: 'feature/review' }
          : { id: 71, web_url: 'https://gitlab.test/team/project' };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );

    await expect(
      resolveReviewSource(createDatabase(), createRepository(1, 'https://gitlab.test/team/project.git'), {
        targetType: 'mr',
        mrIid: 9,
        headSha: 'c'.repeat(40),
      }),
    ).rejects.toThrow('Merge request head changed before review admission');
  });

  it('reads an admitted merge request diff at its immutable SHA pair', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('/repository/compare')
        ? {
            compare_timeout: false,
            overflow: false,
            diffs: [{ old_path: 'src/action.ts', new_path: 'src/action.ts', diff: '@@ -1 +1 @@\n-old()\n+new()' }],
          }
        : url.includes('/merge_requests/9')
          ? { sha: projectHead, diff_refs: { base_sha: projectBase }, source_branch: 'feature/review' }
          : { id: 71, web_url: 'https://gitlab.test/team/project' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const database = createDatabase();
    const repository = createRepository(1, 'https://gitlab.test/team/project.git');
    const source = await resolveReviewSource(database, repository, {
      targetType: 'mr',
      mrIid: 9,
      headSha: projectHead,
    });

    const diff = await readPinnedReviewSource(database, repository, source);

    expect(diff).toContain('+new()');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(
      `https://gitlab.test/api/v4/projects/team%2Fproject/repository/compare?from=${projectBase}&to=${projectHead}`,
    );
  });

  it('collects pinned callers and tests from a verified checkout, even when the working tree differs', async () => {
    const file = 'handler.ts';
    const content = 'export function acceptRevision() { return true; }';
    writeFileSync(join(repositoryPath, file), content);
    writeFileSync(join(repositoryPath, 'route.ts'), 'const accepted = acceptRevision();');
    writeFileSync(join(repositoryPath, 'handler.test.ts'), 'expect(acceptRevision()).toBe(true);');
    execFileSync('git', ['-C', repositoryPath, 'add', '.']);
    execFileSync('git', ['-C', repositoryPath, 'commit', '-m', 'pinned evidence']);
    const head = execFileSync('git', ['-C', repositoryPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(join(repositoryPath, 'route.ts'), 'uncommitted content');
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('/merge_requests/')
        ? {
            sha: head,
            diff_refs: { base_sha: commitSha },
            title: 'Active revision',
            description: 'Keep accepting requests',
            target_branch: 'main',
          }
        : url.includes('/repository/compare')
          ? { diffs: [{ old_path: file, new_path: file, diff: '@@ -0,0 +1 @@\n+' + content }] }
          : { id: 71, web_url: 'https://gitlab.test/team/project' };
      return new Response(JSON.stringify(body));
    });
    vi.stubGlobal('fetch', fetchMock);
    const db = createDatabase();
    const repo = createRepository(1, 'https://gitlab.test/team/project.git');
    const source = await resolveReviewSource(db, repo, { targetType: 'mr', mrIid: 9 });
    const result = await readMrReviewContext(db, repo, source, true);
    expect(result.evidence).toContain('Keep accepting requests');
    expect(result.evidence).toContain('const accepted = acceptRevision()');
    expect(result.evidence).toContain('handler.test.ts');
    expect(result.evidence).not.toContain('uncommitted content');
    expect(result.hasSourceEvidence).toBe(true);
    const limited = await readMrReviewContext(db, repo, source, false);
    expect(limited.hasSourceEvidence).toBe(false);
    expect(limited.evidence).not.toContain('route.ts');
    expect(limited.limitations).toContain('Repository file access was unavailable for supplementary lookup.');
  });

  it('collects separated changes in the same file and reports sampled coverage', async () => {
    const points = [10, 45, 80, 115];
    const source = Array.from({ length: 135 }, (_, i) => 'row ' + (i + 1)).join('\n');
    const patch = points.map((n) => '@@ -' + n + ' +' + n + ' @@\n-old' + n + '()\n+new' + n + '()').join('\n');
    const result = await collectReviewEvidence(
      [{ path: 'src/actions.ts', oldPath: 'src/actions.ts', patch }],
      projectHead,
      null,
      {
        read: async () => source,
        related: async () => [],
      },
    );
    expect(result.snippets.map((snippet) => snippet.start)).toEqual([2, 72, 107]);
    expect(result.limitations.join(' ')).toContain('3 of 4 included hunks');
  });

  it('prioritizes whole hunks across files and identifies omitted patches', () => {
    const change = {
      path: 'src/a.ts',
      oldPath: 'src/a.ts',
      patch: '@@ -1 +1 @@\n-a\n+b\n@@ -4 +4 @@\n-a\n+' + 'c'.repeat(200),
    };
    const other = { path: 'lib/b.ts', oldPath: 'lib/b.ts', patch: '@@ -1 +1 @@\n-1\n+2' };
    const result = budgetReviewDiff([change, other, { ...other, path: 'empty.ts', patch: null }], 120);
    expect(Buffer.byteLength(result.diff)).toBeLessThanOrEqual(120);
    expect(result.diff).toContain('+++ b/lib/b.ts');
    expect(result.diff).toContain('+++ b/src/a.ts');
    expect(result.limitations).toEqual([
      'src/a.ts: reviewed 1/2 hunks within the input budget.',
      'empty.ts: provider supplied no readable hunks.',
    ]);
  });

  it('keeps valid new-side line numbers when a single changed file exceeds the diff budget', () => {
    const rows = Array.from({ length: 2400 }, (_, index) => '+' + String(index + 1).padEnd(112, 'x'));
    const file = { path: 'src/new.ts', oldPath: 'src/new.ts', patch: '@@ -0,0 +1,2400 @@\n' + rows.join('\n') };
    const result = budgetReviewDiff([file]);
    expect(Buffer.byteLength(result.diff)).toBeLessThanOrEqual(200_000);
    expect(result.diff).toContain('@@ -0,0 +1,');
    for (const match of result.diff.matchAll(/^@@ -0,0 \+(\d+),(\d+) @@\n\+(\d+)x/gm)) {
      expect(match[1]).toBe(match[3]);
    }
    expect(result.limitations.join(' ')).toContain('src/new.ts: reviewed');
  });

  it('retrieves remote code at the pinned GitHub merge base and head when no checkout is available', async () => {
    const ancestor = 'c'.repeat(40);
    const paths: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      paths.push(url.pathname + url.search);
      if (url.pathname.includes('/issues/12')) {
        expect(init?.headers).toEqual({});
        return new Response(JSON.stringify({ title: 'Public issue', body: 'Keep old contract' }));
      }
      if (url.pathname.includes('/pulls/'))
        return new Response(
          JSON.stringify({
            title: 'Repair public contract',
            body: 'Closes #12',
            head: { sha: projectHead },
            base: { sha: projectBase },
          }),
        );
      if (url.pathname.includes('/compare/'))
        return new Response(
          JSON.stringify({
            merge_base_commit: { sha: ancestor },
            files: [
              {
                filename: 'src/entry.ts',
                previous_filename: 'src/old.ts',
                patch: '@@ -1 +1 @@\n-old()\n+export function acceptRevision() {}',
              },
            ],
          }),
        );
      if (url.pathname.includes('/contents/')) {
        if (url.pathname.endsWith('/src/')) return new Response(JSON.stringify([{ path: 'src/use.ts', type: 'file' }]));
        const body = url.pathname.endsWith('/use.ts')
          ? 'const allowed = acceptRevision();'
          : url.pathname.endsWith('/entry.ts')
            ? 'export function acceptRevision() {}'
            : 'old()';
        return new Response(JSON.stringify({ encoding: 'base64', content: Buffer.from(body).toString('base64') }));
      }
      return new Response(JSON.stringify({ id: 1, html_url: 'https://github.com/owner/project' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const repo = createRepository(1, 'https://github.com/owner/project', 'missing');
    const db = createDatabase('github');
    const source = await resolveReviewSource(db, repo, { targetType: 'mr', mrIid: 9 });
    const result = await readMrReviewContext(db, repo, source, true);
    expect(paths).toContain(`/repos/owner/project/contents/src/old.ts?ref=${ancestor}`);
    expect(paths).toContain(`/repos/owner/project/contents/src/use.ts?ref=${projectHead}`);
    expect(result.evidence).toContain('const allowed = acceptRevision();');
    expect(result.evidence).toContain('Keep old contract');
  });

  it('marks collapsed or binary merge-request patches as omitted instead of failing the review context', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('/repository/compare')
        ? {
            compare_timeout: false,
            overflow: false,
            diffs: [
              { old_path: 'src/action.ts', new_path: 'src/action.ts', diff: '@@ -1 +1 @@\n-old()\n+new()' },
              { old_path: 'yarn.lock', new_path: 'yarn.lock', collapsed: true, too_large: true, diff: '' },
            ],
          }
        : url.includes('/merge_requests/9')
          ? { sha: projectHead, diff_refs: { base_sha: projectBase }, source_branch: 'feature/review' }
          : { id: 71, web_url: 'https://gitlab.test/team/project' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const database = createDatabase();
    const repository = createRepository(1, 'https://gitlab.test/team/project.git');
    const source = await resolveReviewSource(database, repository, {
      targetType: 'mr',
      mrIid: 9,
      headSha: projectHead,
    });

    const diff = await readPinnedReviewSource(database, repository, source);

    expect(diff).toContain('+new()');
    expect(diff).toContain('Binary files a/yarn.lock and b/yarn.lock differ (patch omitted by provider)');
  });
});
