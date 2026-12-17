/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import {
  CI_GATE_RUNS_COLLECTION,
  CI_GIT_FEEDBACK_OUTBOX_COLLECTION,
  CI_PIPELINES_COLLECTION,
  GIT_ACCOUNTS_COLLECTION,
  GIT_REPOSITORIES_COLLECTION,
  GIT_REVIEW_REQUESTS_COLLECTION,
  NAMESPACE,
} from '../../shared/constants';
import type {
  CiGateRunRecord,
  CiPipelineRecord,
  CiTriageSummary,
  GitCommitStatusState,
  ParsedGitWebhookEvent,
} from '../../shared/types';

export type HttpFetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface ResolvedRepoGitAuth {
  provider: 'github' | 'gitlab';
  pat: string;
  apiBase: string;
  projectPath: string;
  encodedProject: string;
  repoWebUrl: string;
}

const MAX_COMMENT_PAGES = 20;
const COMMENTS_PER_PAGE = 100;
const MAX_OUTBOX_ATTEMPTS = 6;

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function verifyConstantTimeSecret(expected: string, actual: string): boolean {
  const cleanExpected = expected.trim();
  const cleanActual = actual.trim();
  if (!cleanExpected || !cleanActual) return false;
  const bufA = Buffer.from(cleanExpected, 'utf8');
  const bufB = Buffer.from(cleanActual, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyGitHubHmacSignature(secret: string, rawBody: string, signatureHeader: string): boolean {
  const cleanSecret = secret.trim();
  const cleanHeader = signatureHeader.trim();
  if (!cleanSecret || !cleanHeader.startsWith('sha256=')) return false;
  const digest = `sha256=${createHmac('sha256', cleanSecret).update(rawBody, 'utf8').digest('hex')}`;
  return verifyConstantTimeSecret(digest, cleanHeader);
}

export function matchesBranchPattern(branch: string, patternRaw?: string | null): boolean {
  const cleanBranch = branch.trim();
  if (!cleanBranch) return false;
  const raw = String(patternRaw ?? '*').trim();
  if (!raw || raw === '*') return true;

  const patterns = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (patterns.length === 0) return true;

  return patterns.some((pat) => {
    if (pat === '*') return true;
    const escaped = pat
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*');
    return new RegExp(`^${escaped}$`).test(cleanBranch);
  });
}

export function parseStickyCommentVersionMarker(body: string): {
  pipelineKey?: string;
  pipelineId?: number;
  mrIid?: number;
  gateRunId?: number;
  commitSha?: string;
} | null {
  const v2Match = /<!--\s*nocobase-ci:([^\r\n>]+?)\s*-->/.exec(body);
  if (v2Match) {
    const kv: Record<string, string> = {};
    for (const pair of v2Match[1].split(';')) {
      const eq = pair.indexOf('=');
      if (eq > 0) {
        kv[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
    }
    return {
      pipelineKey: kv.pipeline,
      pipelineId: kv.pipelineId ? Number(kv.pipelineId) : undefined,
      mrIid: kv.mr ? Number(kv.mr) : undefined,
      gateRunId: kv.gateRun ? Number(kv.gateRun) : undefined,
      commitSha: kv.sha,
    };
  }
  const legacyMatch = /<!--\s*nocobase-ci-summary:pipeline-(\d+):mr-(\d+)\s*-->/.exec(body);
  if (legacyMatch) {
    return {
      pipelineId: Number(legacyMatch[1]),
      mrIid: Number(legacyMatch[2]),
    };
  }
  return null;
}

function hasNextLinkHeader(resp: Response): boolean {
  const link = resp.headers?.get?.('link') || resp.headers?.get?.('Link') || '';
  if (link && /rel=["']?next["']?/i.test(link)) {
    return true;
  }
  const nextPage = resp.headers?.get?.('x-next-page') || '';
  return Boolean(nextPage && Number(nextPage) > 0);
}

export function parseGitWebhookPayload(
  headers: Record<string, string | undefined>,
  body: unknown,
): ParsedGitWebhookEvent {
  const payload = isPlainRecord(body) ? body : {};
  const ghEvent = (headers['x-github-event'] || '').toLowerCase();
  const glEvent = (headers['x-gitlab-event'] || '').toLowerCase();

  if (ghEvent) {
    const repoObj = isPlainRecord(payload.repository) ? payload.repository : {};
    const repoUrl = typeof repoObj.html_url === 'string' ? repoObj.html_url : undefined;
    const projectPath = typeof repoObj.full_name === 'string' ? repoObj.full_name : undefined;
    const senderObj = isPlainRecord(payload.sender) ? payload.sender : {};
    const sender = typeof senderObj.login === 'string' ? senderObj.login : null;

    if (ghEvent === 'push') {
      const ref = String(payload.ref || '');
      if (!ref.startsWith('refs/heads/') || payload.deleted === true) {
        return {
          provider: 'github',
          eventType: 'ignored',
          branch: '',
          commitSha: '',
          reason: 'Not an active branch push',
        };
      }
      const branch = ref.slice('refs/heads/'.length);
      const afterSha = String(payload.after || '');
      const headCommit = isPlainRecord(payload.head_commit) ? payload.head_commit : {};
      return {
        provider: 'github',
        eventType: 'push',
        repoUrl,
        projectPath,
        branch,
        commitSha: afterSha,
        baseSha: typeof payload.before === 'string' ? payload.before : null,
        commitMessage: typeof headCommit.message === 'string' ? headCommit.message : null,
        sender,
      };
    }

    if (ghEvent === 'pull_request') {
      const action = String(payload.action || '');
      const pr = isPlainRecord(payload.pull_request) ? payload.pull_request : {};
      if (!['opened', 'synchronize', 'reopened'].includes(action) || pr.state === 'closed') {
        return {
          provider: 'github',
          eventType: 'ignored',
          branch: '',
          commitSha: '',
          reason: `Unsupported PR action "${action}"`,
        };
      }
      const head = isPlainRecord(pr.head) ? pr.head : {};
      const base = isPlainRecord(pr.base) ? pr.base : {};
      return {
        provider: 'github',
        eventType: 'merge_request',
        repoUrl,
        projectPath,
        branch: String(head.ref || ''),
        targetBranch: typeof base.ref === 'string' ? base.ref : null,
        commitSha: String(head.sha || ''),
        baseSha: typeof base.sha === 'string' ? base.sha : null,
        commitMessage: typeof pr.title === 'string' ? pr.title : null,
        mrIid: typeof pr.number === 'number' ? pr.number : Number(payload.number || 0) || null,
        sender,
      };
    }

    return {
      provider: 'github',
      eventType: 'ignored',
      branch: '',
      commitSha: '',
      reason: `Unhandled GitHub event "${ghEvent}"`,
    };
  }

  // GitLab payload detection
  const objectKind = String(payload.object_kind || '');
  const project = isPlainRecord(payload.project) ? payload.project : {};
  const repoUrl = typeof project.web_url === 'string' ? project.web_url : undefined;
  const projectPath = typeof project.path_with_namespace === 'string' ? project.path_with_namespace : undefined;
  const userObj = isPlainRecord(payload.user) ? payload.user : {};
  const sender =
    typeof userObj.username === 'string'
      ? userObj.username
      : typeof payload.user_username === 'string'
        ? payload.user_username
        : null;

  if (objectKind === 'push' || glEvent.includes('push')) {
    const ref = String(payload.ref || '');
    const after = String(payload.after || '');
    if (!ref.startsWith('refs/heads/') || /^0+$/.test(after)) {
      return {
        provider: 'gitlab',
        eventType: 'ignored',
        branch: '',
        commitSha: '',
        reason: 'Deleted or non-branch ref',
      };
    }
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    const lastCommit =
      commits.length > 0 && isPlainRecord(commits[commits.length - 1]) ? commits[commits.length - 1] : {};
    return {
      provider: 'gitlab',
      eventType: 'push',
      repoUrl,
      projectPath,
      branch: ref.slice('refs/heads/'.length),
      commitSha: after,
      baseSha: typeof payload.before === 'string' ? payload.before : null,
      commitMessage: typeof lastCommit.message === 'string' ? lastCommit.message : null,
      sender,
    };
  }

  if (objectKind === 'merge_request' || glEvent.includes('merge request')) {
    const attrs = isPlainRecord(payload.object_attributes) ? payload.object_attributes : {};
    const action = String(attrs.action || 'open');
    const state = String(attrs.state || 'opened');
    if (state !== 'opened' || !['open', 'update', 'reopen'].includes(action)) {
      return {
        provider: 'gitlab',
        eventType: 'ignored',
        branch: '',
        commitSha: '',
        reason: `Ignored MR action="${action}" state="${state}"`,
      };
    }
    const lastCommit = isPlainRecord(attrs.last_commit) ? attrs.last_commit : {};
    return {
      provider: 'gitlab',
      eventType: 'merge_request',
      repoUrl,
      projectPath,
      branch: String(attrs.source_branch || ''),
      targetBranch: typeof attrs.target_branch === 'string' ? attrs.target_branch : null,
      commitSha: String(lastCommit.id || attrs.last_commit_id || ''),
      commitMessage: typeof attrs.title === 'string' ? attrs.title : null,
      mrIid: typeof attrs.iid === 'number' ? attrs.iid : Number(attrs.iid || 0) || null,
      sender,
    };
  }

  return {
    provider: 'gitlab',
    eventType: 'ignored',
    branch: '',
    commitSha: '',
    reason: 'Unrecognized webhook event payload',
  };
}

export class GitFeedbackService {
  private fetchImpl: HttpFetchLike = (url, init) => fetch(url, init);

  constructor(private readonly app: Application) {}

  setHttpFetch(fn: HttpFetchLike): void {
    this.fetchImpl = fn;
  }

  async decryptSecret(raw: unknown): Promise<string> {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    const encryptor = (this.app as unknown as { aesEncryptor?: { decrypt(v: string): Promise<string> | string } })
      .aesEncryptor;
    if (!encryptor) return raw.trim();
    try {
      return await encryptor.decrypt(raw.trim());
    } catch {
      return raw.trim();
    }
  }

  async resolveRepoAuth(gitRepositoryId?: number | null): Promise<ResolvedRepoGitAuth | null> {
    if (!gitRepositoryId) return null;
    try {
      if (!this.app.db.getCollection(GIT_REPOSITORIES_COLLECTION)) return null;
    } catch {
      return null;
    }

    const repo = (await this.app.db
      .getRepository(GIT_REPOSITORIES_COLLECTION)
      .findOne({ filterByTk: gitRepositoryId })) as Model | null;
    if (!repo) return null;

    const repoUrlRaw = String(repo.get('repoUrl') || '').trim();
    if (!repoUrlRaw) return null;
    const parsedRepoUrl = new URL(repoUrlRaw);
    if (parsedRepoUrl.protocol !== 'https:' && parsedRepoUrl.protocol !== 'http:') {
      throw new Error(`Unsupported Git repository URL protocol: ${parsedRepoUrl.protocol}`);
    }

    let pat = '';
    let providerHint = '';
    let accountBaseUrl = '';

    const gitAccountId = repo.get('gitAccountId');
    if (
      (typeof gitAccountId === 'number' || typeof gitAccountId === 'string') &&
      this.hasCollection(GIT_ACCOUNTS_COLLECTION)
    ) {
      const account = (await this.app.db
        .getRepository(GIT_ACCOUNTS_COLLECTION)
        .findOne({ filterByTk: gitAccountId })) as Model | null;
      if (account) {
        pat = await this.decryptSecret(account.get('pat'));
        providerHint = String(account.get('provider') || '').toLowerCase();
        accountBaseUrl = String(account.get('baseUrl') || '').trim();
      }
    }

    const cleanPath = parsedRepoUrl.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    const isGitHub = providerHint === 'github' || parsedRepoUrl.hostname === 'github.com';
    const origin = (accountBaseUrl || `${parsedRepoUrl.protocol}//${parsedRepoUrl.host}`).replace(/\/+$/, '');
    const apiBase = isGitHub
      ? parsedRepoUrl.hostname === 'github.com'
        ? 'https://api.github.com'
        : `${origin}/api/v3`
      : `${origin}/api/v4`;

    return {
      provider: isGitHub ? 'github' : 'gitlab',
      pat,
      apiBase,
      projectPath: cleanPath,
      encodedProject: encodeURIComponent(cleanPath),
      repoWebUrl: `${parsedRepoUrl.protocol}//${parsedRepoUrl.host}/${cleanPath}`,
    };
  }

  private hasCollection(name: string): boolean {
    try {
      return Boolean(this.app.db.getCollection(name));
    } catch {
      return false;
    }
  }

  async verifyBranchHeadSha(params: { gitRepositoryId?: number | null; branch: string; expectedSha: string }): Promise<{
    verified: boolean;
    configured: boolean;
    actualHeadSha?: string | null;
    protected?: boolean;
    detail: string;
  }> {
    const auth = await this.resolveRepoAuth(params.gitRepositoryId);
    if (!auth || !auth.pat) {
      return {
        verified: false,
        configured: false,
        detail: 'Git repository PAT is not configured for remote branch HEAD verification',
      };
    }

    const encodedBranch = encodeURIComponent(params.branch.trim());
    try {
      if (auth.provider === 'github') {
        const resp = await this.fetchImpl(`${auth.apiBase}/repos/${auth.projectPath}/branches/${encodedBranch}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${auth.pat}`,
            Accept: 'application/vnd.github.v3+json',
          },
        });
        if (!resp.ok) {
          return {
            verified: false,
            configured: true,
            detail: `GitHub branch API returned HTTP ${resp.status} for branch "${params.branch}"`,
          };
        }
        const data = (await resp.json()) as { commit?: { sha?: string }; protected?: boolean };
        const headSha = String(data?.commit?.sha || '').trim();
        return {
          verified: Boolean(headSha && headSha === params.expectedSha),
          configured: true,
          actualHeadSha: headSha || null,
          protected: data.protected === true,
          detail:
            headSha === params.expectedSha
              ? `Verified GitHub branch "${params.branch}" HEAD matches ${headSha.slice(0, 12)}`
              : `Branch "${params.branch}" HEAD is ${headSha.slice(0, 12)}, expected ${params.expectedSha.slice(
                  0,
                  12,
                )}`,
        };
      }

      const resp = await this.fetchImpl(
        `${auth.apiBase}/projects/${auth.encodedProject}/repository/branches/${encodedBranch}`,
        {
          method: 'GET',
          headers: {
            'PRIVATE-TOKEN': auth.pat,
            Accept: 'application/json',
          },
        },
      );
      if (!resp.ok) {
        return {
          verified: false,
          configured: true,
          detail: `GitLab branch API returned HTTP ${resp.status} for branch "${params.branch}"`,
        };
      }
      const data = (await resp.json()) as { commit?: { id?: string }; protected?: boolean };
      const headSha = String(data?.commit?.id || '').trim();
      return {
        verified: Boolean(headSha && headSha === params.expectedSha),
        configured: true,
        actualHeadSha: headSha || null,
        protected: data.protected === true,
        detail:
          headSha === params.expectedSha
            ? `Verified GitLab branch "${params.branch}" HEAD matches ${headSha.slice(0, 12)}`
            : `Branch "${params.branch}" HEAD is ${headSha.slice(0, 12)}, expected ${params.expectedSha.slice(0, 12)}`,
      };
    } catch (error) {
      return {
        verified: false,
        configured: true,
        detail: `Failed querying branch HEAD from Git API: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async verifyMergedRelease(params: {
    gitRepositoryId: number;
    branch: string;
    expectedSha: string;
  }): Promise<boolean> {
    if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(params.expectedSha)) return false;
    const head = await this.verifyBranchHeadSha(params);
    if (!head.verified || !head.protected) return false;
    const auth = await this.resolveRepoAuth(params.gitRepositoryId);
    if (!auth?.pat) return false;
    const github = auth.provider === 'github';
    const url = github
      ? `${auth.apiBase}/repos/${auth.projectPath}/commits/${params.expectedSha}/pulls`
      : `${auth.apiBase}/projects/${auth.encodedProject}/repository/commits/${params.expectedSha}/merge_requests`;
    const response = await this.fetchImpl(`${url}?per_page=100`, {
      method: 'GET',
      headers: github
        ? { Authorization: `Bearer ${auth.pat}`, Accept: 'application/vnd.github+json' }
        : { 'PRIVATE-TOKEN': auth.pat, Accept: 'application/json' },
    });
    if (!response.ok) return false;
    const merges: unknown = await response.json();
    return (
      Array.isArray(merges) &&
      merges.some((item: unknown) => {
        if (!isPlainRecord(item) || !item.merged_at) return false;
        if (github) {
          return (
            isPlainRecord(item.base) && item.base.ref === params.branch && item.merge_commit_sha === params.expectedSha
          );
        }
        const mergedSha = item.squash_commit_sha || item.merge_commit_sha || item.sha;
        return (
          item.state === 'merged' &&
          item.target_branch === params.branch &&
          (item.merge_commit_sha === params.expectedSha || mergedSha === params.expectedSha)
        );
      })
    );
  }

  private async enqueueOutboxItem(params: {
    gateRunId?: number | null;
    pipelineId?: number | null;
    gitRepositoryId?: number | null;
    kind: 'commit_status' | 'sticky_comment';
    payload: Record<string, unknown>;
    lastError: string;
  }): Promise<void> {
    if (!params.gateRunId || !params.pipelineId || !this.hasCollection(CI_GIT_FEEDBACK_OUTBOX_COLLECTION)) {
      return;
    }
    const repo = this.app.db.getRepository(CI_GIT_FEEDBACK_OUTBOX_COLLECTION);
    const existing = (await repo
      .findOne({
        filter: {
          gateRunId: params.gateRunId,
          kind: params.kind,
          status: 'pending',
        },
      })
      .catch(() => null)) as Model | null;

    const nextRetryAt = new Date(Date.now() + 15_000).toISOString();
    if (existing) {
      await existing
        .update({
          payload: params.payload,
          lastError: params.lastError.slice(0, 1000),
          nextRetryAt,
        })
        .catch(() => undefined);
      return;
    }

    await repo
      .create({
        values: {
          gateRunId: params.gateRunId,
          pipelineId: params.pipelineId,
          gitRepositoryId: params.gitRepositoryId ?? null,
          kind: params.kind,
          payload: params.payload,
          status: 'pending',
          attempts: 1,
          nextRetryAt,
          lastError: params.lastError.slice(0, 1000),
        },
      })
      .catch(() => undefined);
  }

  async publishCommitStatus(params: {
    gateRunId?: number | null;
    pipelineId?: number | null;
    gitRepositoryId?: number | null;
    commitSha: string;
    branch?: string | null;
    state: GitCommitStatusState;
    context: string;
    description: string;
    targetUrl?: string;
    skipOutboxOnError?: boolean;
  }): Promise<{ published: boolean; queuedRetry?: boolean; provider?: string; detail: string }> {
    const auth = await this.resolveRepoAuth(params.gitRepositoryId);
    if (!auth || !auth.pat || !params.commitSha) {
      return { published: false, detail: 'Git repository or PAT not configured; skipped commit status' };
    }

    const desc = params.description.slice(0, 138);
    try {
      if (auth.provider === 'github') {
        const resp = await this.fetchImpl(`${auth.apiBase}/repos/${auth.projectPath}/statuses/${params.commitSha}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.pat}`,
            Accept: 'application/vnd.github.v3+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            state: params.state,
            context: params.context || 'nocobase/ci-test-manager',
            description: desc,
            ...(params.targetUrl ? { target_url: params.targetUrl } : {}),
          }),
        });
        if (!resp.ok) {
          const errDetail = `GitHub status API returned HTTP ${resp.status}`;
          if (!params.skipOutboxOnError) {
            await this.enqueueOutboxItem({
              gateRunId: params.gateRunId,
              pipelineId: params.pipelineId,
              gitRepositoryId: params.gitRepositoryId,
              kind: 'commit_status',
              payload: {
                gitRepositoryId: params.gitRepositoryId ?? null,
                commitSha: params.commitSha,
                branch: params.branch ?? null,
                state: params.state,
                context: params.context,
                description: desc,
                targetUrl: params.targetUrl ?? null,
              },
              lastError: errDetail,
            });
          }
          return { published: false, queuedRetry: !params.skipOutboxOnError, provider: 'github', detail: errDetail };
        }
        return { published: true, provider: 'github', detail: `Published GitHub commit status "${params.state}"` };
      }

      const glState = params.state === 'pending' ? 'running' : params.state === 'success' ? 'success' : 'failed';
      const resp = await this.fetchImpl(
        `${auth.apiBase}/projects/${auth.encodedProject}/statuses/${params.commitSha}`,
        {
          method: 'POST',
          headers: {
            'PRIVATE-TOKEN': auth.pat,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            state: glState,
            name: params.context || 'nocobase/ci-test-manager',
            description: desc,
            ...(params.branch ? { ref: params.branch } : {}),
            ...(params.targetUrl ? { target_url: params.targetUrl } : {}),
          }),
        },
      );
      if (!resp.ok) {
        const errDetail = `GitLab status API returned HTTP ${resp.status}`;
        if (!params.skipOutboxOnError) {
          await this.enqueueOutboxItem({
            gateRunId: params.gateRunId,
            pipelineId: params.pipelineId,
            gitRepositoryId: params.gitRepositoryId,
            kind: 'commit_status',
            payload: {
              gitRepositoryId: params.gitRepositoryId ?? null,
              commitSha: params.commitSha,
              branch: params.branch ?? null,
              state: params.state,
              context: params.context,
              description: desc,
              targetUrl: params.targetUrl ?? null,
            },
            lastError: errDetail,
          });
        }
        return { published: false, queuedRetry: !params.skipOutboxOnError, provider: 'gitlab', detail: errDetail };
      }
      return { published: true, provider: 'gitlab', detail: `Published GitLab commit status "${glState}"` };
    } catch (error) {
      const errDetail = `Commit status HTTP request failed: ${error instanceof Error ? error.message : String(error)}`;
      if (!params.skipOutboxOnError) {
        await this.enqueueOutboxItem({
          gateRunId: params.gateRunId,
          pipelineId: params.pipelineId,
          gitRepositoryId: params.gitRepositoryId,
          kind: 'commit_status',
          payload: {
            gitRepositoryId: params.gitRepositoryId ?? null,
            commitSha: params.commitSha,
            branch: params.branch ?? null,
            state: params.state,
            context: params.context,
            description: desc,
            targetUrl: params.targetUrl ?? null,
          },
          lastError: errDetail,
        });
      }
      return { published: false, queuedRetry: !params.skipOutboxOnError, detail: errDetail };
    }
  }

  unverifiedImageMessage(): string {
    return this.app.i18n.t('The tested QA image could not be verified against this commit.', { ns: NAMESPACE });
  }

  buildStickyCommentMarkdown(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRun: Record<string, unknown> | null;
    triage?: CiTriageSummary | null;
    workbenchUrl?: string;
  }): { marker: string; markdown: string } {
    const marker = `<!-- nocobase-ci:pipeline=${params.pipeline.key};pipelineId=${params.pipeline.id};mr=${
      params.gateRun.mrIid ?? 0
    };gateRun=${params.gateRun.id};sha=${params.gateRun.commitSha} -->`;
    const verdict = String(params.testRun?.verdict || params.gateRun.testVerdict || params.gateRun.state).toUpperCase();
    const approvalState = String(params.gateRun.approvalState || 'not_required').toUpperCase();
    const deployOutcome = String(params.gateRun.deployOutcome || 'not_applicable').toUpperCase();
    const reasonCode = String(params.testRun?.verdictReasonCode || params.gateRun.verdictReasonCode || '');

    const unverifiedImage =
      params.gateRun.commitStatusState === 'error' &&
      (verdict === 'PASSED' || (verdict === 'DIFF_MISMATCH' && approvalState === 'APPROVED'));
    const successIcon = unverifiedImage ? '⚠️' : '✅';
    const badge =
      verdict === 'PASSED'
        ? `${successIcon} PASSED`
        : verdict === 'DIFF_MISMATCH' && approvalState === 'APPROVED'
          ? `${successIcon} DIFF MISMATCH (QA APPROVED)`
          : verdict === 'DIFF_MISMATCH'
            ? '⚠️ DIFF MISMATCH'
            : verdict === 'CANCELED'
              ? '⚪ CANCELED'
              : `❌ ${verdict}`;

    const metrics = isPlainRecord(params.testRun?.summaryMetrics) ? params.testRun.summaryMetrics : {};
    const total = Number(metrics.total ?? 0);
    const passed = Number(metrics.passed ?? 0);
    const flaky = Number(metrics.flaky ?? 0);
    const diffMismatch = Number(metrics.diffMismatch ?? 0);
    const failed = Number(metrics.failed ?? 0);
    const skipped = Number(metrics.skipped ?? 0);
    const durationMs = Number(metrics.durationMs ?? params.testRun?.durationMs ?? 0);
    const schemaUsed = String(params.testRun?.ephemeralSchemaName || 'tenant-default');

    const lines = [
      marker,
      `### NocoBase CI Quality Gate — ${badge}`,
      ...(unverifiedImage ? ['', this.unverifiedImageMessage()] : []),
      '',
      `| Pipeline | Commit | Branch | Test Verdict | Approval | Deploy | Schema | Duration |`,
      `| --- | --- | --- | --- | --- | --- | --- | --- |`,
      `| **${params.pipeline.name}** | \`${params.gateRun.commitSha.slice(0, 8)}\` | \`${
        params.gateRun.branch
      }\` | \`${verdict}${
        reasonCode ? ` (${reasonCode})` : ''
      }\` | \`${approvalState}\` | \`${deployOutcome}\` | \`${schemaUsed}\` | ${(durationMs / 1000).toFixed(1)}s |`,
      '',
      `| Total | Passed | Flaky | Diff Mismatch | Failed | Skipped |`,
      `| :---: | :---: | :---: | :---: | :---: | :---: |`,
      `| ${total} | ${passed} | ${flaky} | ${diffMismatch} | ${failed} | ${skipped} |`,
    ];

    if (params.triage) {
      lines.push(
        '',
        `#### 🤖 AI Failure Triage (\`${params.triage.classification}\`, confidence ${Math.round(
          params.triage.confidence * 100,
        )}%)`,
        `- **Root Cause:** ${params.triage.rootCause}`,
        `- **Suggested Action:** ${params.triage.suggestedAction}`,
      );
      if (Array.isArray(params.triage.suspectedFiles) && params.triage.suspectedFiles.length > 0) {
        lines.push(`- **Suspected Files:** ${params.triage.suspectedFiles.map((f) => `\`${f}\``).join(', ')}`);
      }
    }

    if (params.workbenchUrl) {
      lines.push('', `[🔍 Inspect Multi-Layer Diff & Artifacts in NocoBase](${params.workbenchUrl})`);
    }

    return { marker, markdown: lines.join('\n') };
  }

  private findMatchingCommentInPage(
    items: Array<{ id?: number; body?: string }>,
    pipeline: CiPipelineRecord,
    mrIid: number,
  ): { id: string; gateRunId?: number } | null {
    for (const item of items) {
      if (!item?.id || typeof item.body !== 'string') continue;
      const parsed = parseStickyCommentVersionMarker(item.body);
      if (!parsed) continue;
      const matchesPipeline =
        (parsed.pipelineKey && parsed.pipelineKey === pipeline.key) ||
        (parsed.pipelineId && parsed.pipelineId === pipeline.id);
      const matchesMr = !parsed.mrIid || parsed.mrIid === mrIid;
      if (matchesPipeline && matchesMr) {
        return { id: String(item.id), gateRunId: parsed.gateRunId };
      }
    }
    return null;
  }

  async upsertStickyPrComment(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRun: Record<string, unknown> | null;
    triage?: CiTriageSummary | null;
    workbenchUrl?: string;
    skipOutboxOnError?: boolean;
  }): Promise<{
    published: boolean;
    skippedStale?: boolean;
    queuedRetry?: boolean;
    commentId?: string;
    detail: string;
  }> {
    const mrIid = params.gateRun.mrIid;
    if (!mrIid || mrIid <= 0) {
      return { published: false, detail: 'No MR/PR number associated with this CI run' };
    }
    const auth = await this.resolveRepoAuth(params.gateRun.gitRepositoryId ?? params.pipeline.gitRepositoryId);
    if (!auth || !auth.pat) {
      return { published: false, detail: 'Git repository PAT unavailable; skipped PR comment' };
    }

    const { markdown } = this.buildStickyCommentMarkdown(params);

    try {
      if (auth.provider === 'github') {
        const headers = {
          Authorization: `Bearer ${auth.pat}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
        };
        let existingId = params.gateRun.prCommentId || '';
        let existingGateRunId: number | undefined;

        for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
          const listResp = await this.fetchImpl(
            `${auth.apiBase}/repos/${auth.projectPath}/issues/${mrIid}/comments?per_page=${COMMENTS_PER_PAGE}&page=${page}`,
            { method: 'GET', headers },
          );
          if (!listResp.ok) break;
          const comments = (await listResp.json()) as Array<{ id?: number; body?: string }>;
          if (!Array.isArray(comments) || comments.length === 0) break;

          const matched = this.findMatchingCommentInPage(comments, params.pipeline, mrIid);
          if (matched) {
            existingId = matched.id;
            existingGateRunId = matched.gateRunId;
            break;
          }
          if (comments.length < COMMENTS_PER_PAGE && !hasNextLinkHeader(listResp)) {
            break;
          }
        }

        if (existingGateRunId && existingGateRunId > params.gateRun.id) {
          return {
            published: false,
            skippedStale: true,
            commentId: existingId,
            detail: `Skipped overwriting sticky comment because newer gate run #${existingGateRunId} already published`,
          };
        }

        if (existingId) {
          const patchResp = await this.fetchImpl(
            `${auth.apiBase}/repos/${auth.projectPath}/issues/comments/${existingId}`,
            {
              method: 'PATCH',
              headers,
              body: JSON.stringify({ body: markdown }),
            },
          );
          if (patchResp.ok) {
            return { published: true, commentId: existingId, detail: `Updated GitHub PR #${mrIid} comment` };
          }
        }

        const createResp = await this.fetchImpl(`${auth.apiBase}/repos/${auth.projectPath}/issues/${mrIid}/comments`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: markdown }),
        });
        if (!createResp.ok) {
          const errDetail = `Failed to post GitHub PR comment (HTTP ${createResp.status})`;
          if (!params.skipOutboxOnError) {
            await this.enqueueOutboxItem({
              gateRunId: params.gateRun.id,
              pipelineId: params.pipeline.id,
              gitRepositoryId: params.gateRun.gitRepositoryId ?? params.pipeline.gitRepositoryId,
              kind: 'sticky_comment',
              payload: { workbenchUrl: params.workbenchUrl ?? null },
              lastError: errDetail,
            });
          }
          return { published: false, queuedRetry: !params.skipOutboxOnError, detail: errDetail };
        }
        const created = (await createResp.json()) as { id?: number };
        return {
          published: true,
          commentId: created.id ? String(created.id) : undefined,
          detail: `Created GitHub PR #${mrIid} sticky summary comment`,
        };
      }

      // GitLab MR Note upsert with full pagination
      const headers = {
        'PRIVATE-TOKEN': auth.pat,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      let existingNoteId = params.gateRun.prCommentId || '';
      let existingGateRunId: number | undefined;

      for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
        const listResp = await this.fetchImpl(
          `${auth.apiBase}/projects/${auth.encodedProject}/merge_requests/${mrIid}/notes?per_page=${COMMENTS_PER_PAGE}&page=${page}`,
          { method: 'GET', headers },
        );
        if (!listResp.ok) break;
        const notes = (await listResp.json()) as Array<{ id?: number; body?: string }>;
        if (!Array.isArray(notes) || notes.length === 0) break;

        const matched = this.findMatchingCommentInPage(notes, params.pipeline, mrIid);
        if (matched) {
          existingNoteId = matched.id;
          existingGateRunId = matched.gateRunId;
          break;
        }
        if (notes.length < COMMENTS_PER_PAGE && !hasNextLinkHeader(listResp)) {
          break;
        }
      }

      if (existingGateRunId && existingGateRunId > params.gateRun.id) {
        return {
          published: false,
          skippedStale: true,
          commentId: existingNoteId,
          detail: `Skipped overwriting GitLab MR note because newer gate run #${existingGateRunId} already published`,
        };
      }

      if (existingNoteId) {
        const putResp = await this.fetchImpl(
          `${auth.apiBase}/projects/${auth.encodedProject}/merge_requests/${mrIid}/notes/${existingNoteId}`,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({ body: markdown }),
          },
        );
        if (putResp.ok) {
          return { published: true, commentId: existingNoteId, detail: `Updated GitLab MR !${mrIid} note` };
        }
      }

      const createResp = await this.fetchImpl(
        `${auth.apiBase}/projects/${auth.encodedProject}/merge_requests/${mrIid}/notes`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: markdown }),
        },
      );
      if (!createResp.ok) {
        const errDetail = `Failed to post GitLab MR note (HTTP ${createResp.status})`;
        if (!params.skipOutboxOnError) {
          await this.enqueueOutboxItem({
            gateRunId: params.gateRun.id,
            pipelineId: params.pipeline.id,
            gitRepositoryId: params.gateRun.gitRepositoryId ?? params.pipeline.gitRepositoryId,
            kind: 'sticky_comment',
            payload: { workbenchUrl: params.workbenchUrl ?? null },
            lastError: errDetail,
          });
        }
        return { published: false, queuedRetry: !params.skipOutboxOnError, detail: errDetail };
      }
      const created = (await createResp.json()) as { id?: number };
      return {
        published: true,
        commentId: created.id ? String(created.id) : undefined,
        detail: `Created GitLab MR !${mrIid} sticky summary note`,
      };
    } catch (error) {
      const errDetail = `Sticky comment HTTP error: ${error instanceof Error ? error.message : String(error)}`;
      if (!params.skipOutboxOnError) {
        await this.enqueueOutboxItem({
          gateRunId: params.gateRun.id,
          pipelineId: params.pipeline.id,
          gitRepositoryId: params.gateRun.gitRepositoryId ?? params.pipeline.gitRepositoryId,
          kind: 'sticky_comment',
          payload: { workbenchUrl: params.workbenchUrl ?? null },
          lastError: errDetail,
        });
      }
      return { published: false, queuedRetry: !params.skipOutboxOnError, detail: errDetail };
    }
  }

  async flushOutboxBatch(
    loadTestRun: (testRunId: number) => Promise<Record<string, unknown> | null>,
    limit = 15,
    canPublishSuccess?: (
      pipeline: CiPipelineRecord,
      gate: CiGateRunRecord,
      testRun: Record<string, unknown> | null,
    ) => Promise<boolean>,
  ): Promise<number> {
    if (!this.hasCollection(CI_GIT_FEEDBACK_OUTBOX_COLLECTION)) return 0;
    const repo = this.app.db.getRepository(CI_GIT_FEEDBACK_OUTBOX_COLLECTION);
    const nowIso = new Date().toISOString();
    const dueRows = (await repo
      .find({
        filter: {
          status: 'pending',
          $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: nowIso } }],
        },
        sort: ['id'],
        limit,
      })
      .catch(() => [])) as Model[];

    let deliveredCount = 0;
    for (const item of dueRows) {
      const gateRunId = Number(item.get('gateRunId') || 0);
      const pipelineId = Number(item.get('pipelineId') || 0);
      const kind = String(item.get('kind') || '');
      const attempts = Number(item.get('attempts') || 1);
      const payload = isPlainRecord(item.get('payload')) ? item.get('payload') : {};

      const gateModel = (await this.app.db
        .getRepository(CI_GATE_RUNS_COLLECTION)
        .findOne({ filterByTk: gateRunId })
        .catch(() => null)) as Model | null;
      const pipeModel = (await this.app.db
        .getRepository(CI_PIPELINES_COLLECTION)
        .findOne({ filterByTk: pipelineId })
        .catch(() => null)) as Model | null;

      if (!gateModel || !pipeModel) {
        await item.update({ status: 'exhausted', lastError: 'Gate run or pipeline deleted' }).catch(() => undefined);
        continue;
      }

      const gateRun = gateModel.toJSON() as CiGateRunRecord;
      const pipeline = pipeModel.toJSON() as CiPipelineRecord;
      let ok = false;
      let errText = '';

      if (kind === 'commit_status') {
        let state = (payload.state as GitCommitStatusState) || 'error';
        // An older pending status must not replace the final Git verdict after a transient failure.
        if (gateRun.commitStatusState && state !== gateRun.commitStatusState) {
          await item.update({ status: 'delivered', lastError: null });
          deliveredCount += 1;
          continue;
        }
        let description = String(payload.description || '');
        if (state === 'success') {
          const testRun = gateRun.testRunId ? await loadTestRun(gateRun.testRunId) : null;
          if (
            String(payload.commitSha || gateRun.commitSha) !== gateRun.commitSha ||
            Number(payload.gitRepositoryId || gateRun.gitRepositoryId) !== Number(pipeline.gitRepositoryId) ||
            !(await canPublishSuccess?.(pipeline, gateRun, testRun))
          ) {
            state = 'error';
            description = this.unverifiedImageMessage();
          }
        }
        const res = await this.publishCommitStatus({
          gitRepositoryId:
            Number(payload.gitRepositoryId || gateRun.gitRepositoryId || pipeline.gitRepositoryId || 0) || null,
          commitSha: String(payload.commitSha || gateRun.commitSha),
          branch: payload.branch ? String(payload.branch) : gateRun.branch,
          state,
          context: String(payload.context || pipeline.statusContext || 'nocobase/ci-test-manager'),
          description,
          targetUrl: payload.targetUrl ? String(payload.targetUrl) : undefined,
          skipOutboxOnError: true,
        });
        ok = res.published;
        errText = res.detail;
        if (ok) {
          await gateModel
            .update({
              commitStatusState: state,
              gitFeedbackSyncState: 'synced',
            })
            .catch(() => undefined);
        }
      } else if (kind === 'sticky_comment') {
        const testRun = gateRun.testRunId ? await loadTestRun(gateRun.testRunId) : null;
        const res = await this.upsertStickyPrComment({
          pipeline,
          gateRun,
          testRun,
          triage: gateRun.triageResult ?? null,
          workbenchUrl: payload.workbenchUrl ? String(payload.workbenchUrl) : undefined,
          skipOutboxOnError: true,
        });
        ok = res.published || Boolean(res.skippedStale);
        errText = res.detail;
        if (ok) {
          await gateModel
            .update({
              ...(res.commentId ? { prCommentId: res.commentId } : {}),
              gitFeedbackSyncState: 'synced',
            })
            .catch(() => undefined);
        }
      }

      if (ok) {
        deliveredCount += 1;
        await item.update({ status: 'delivered', lastError: null }).catch(() => undefined);
      } else {
        const nextAttempts = attempts + 1;
        if (nextAttempts > MAX_OUTBOX_ATTEMPTS) {
          await item.update({ status: 'exhausted', attempts: nextAttempts, lastError: errText }).catch(() => undefined);
          await gateModel.update({ gitFeedbackSyncState: 'failed' }).catch(() => undefined);
        } else {
          const backoffMs = Math.min(300_000, 15_000 * 2 ** (nextAttempts - 1));
          await item
            .update({
              attempts: nextAttempts,
              nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
              lastError: errText,
            })
            .catch(() => undefined);
        }
      }
    }

    return deliveredCount;
  }

  private hasAttr(collectionName: string, attrName: string): boolean {
    try {
      const col = this.app.db.getCollection(collectionName) as
        | { getField?: (n: string) => unknown; model?: { rawAttributes?: Record<string, unknown> } }
        | undefined;
      return Boolean(col?.getField?.(attrName) || col?.model?.rawAttributes?.[attrName]);
    } catch {
      return false;
    }
  }

  async enrichPendingGitReviewRequests(params: {
    gitRepositoryId?: number | null;
    mrIid?: number | null;
    commitSha: string;
    testRun: Record<string, unknown> | null;
    triage?: CiTriageSummary | null;
  }): Promise<number> {
    if (!params.gitRepositoryId) {
      return 0;
    }

    const verdict = String(params.testRun?.verdict || 'unknown');
    const metrics = isPlainRecord(params.testRun?.summaryMetrics) ? params.testRun.summaryMetrics : {};
    const ciContextLine = [
      `[NocoBase CI Verdict on ${params.commitSha.slice(0, 8)}]`,
      `verdict=${verdict}, passed=${Number(metrics.passed ?? 0)}, failed=${Number(
        metrics.failed ?? 0,
      )}, diffMismatch=${Number(metrics.diffMismatch ?? 0)}, flaky=${Number(metrics.flaky ?? 0)}.`,
      params.triage ? `AI Triage (${params.triage.classification}): ${params.triage.rootCause}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const appendVerdict = (original: unknown) => {
      const instructions =
        typeof original === 'string'
          ? original.replace(/^\[NocoBase CI Verdict on [a-f\d]+\].*$/gim, '').trimEnd()
          : '';
      return [instructions, ciContextLine.replace(/[\r\n]+/g, ' ')].filter(Boolean).join('\n\n');
    };
    let enriched = 0;

    if (this.hasAttr('gitCodeReviews', 'repositoryId') && this.hasAttr('gitCodeReviews', 'metadata')) {
      const reviewFilter: Record<string, unknown> = {
        repositoryId: params.gitRepositoryId,
        ...(params.mrIid && this.hasAttr('gitCodeReviews', 'mrIid') ? { mrIid: params.mrIid } : {}),
        ...(this.hasAttr('gitCodeReviews', 'headSha')
          ? { headSha: params.commitSha }
          : this.hasAttr('gitCodeReviews', 'commitSha')
            ? { commitSha: params.commitSha }
            : {}),
      };
      const reviewModels = (await this.app.db.getRepository('gitCodeReviews').find({
        filter: reviewFilter,
        limit: 10,
      })) as Model[];

      for (const revModel of reviewModels) {
        const status = String(revModel.get('status') || '');
        if (status === 'completed' || status === 'approved') continue;
        const meta = isPlainRecord(revModel.get('metadata'))
          ? { ...(revModel.get('metadata') as Record<string, unknown>) }
          : {};
        meta.ciSummary = ciContextLine;
        meta.ciVerdict = verdict;
        await revModel.update({ metadata: meta });
        enriched += 1;

        if (this.hasAttr('gitReviewInbox', 'reviewId') && this.hasAttr('gitReviewInbox', 'payload')) {
          const inboxRows = (await this.app.db.getRepository('gitReviewInbox').find({
            filter: { repositoryId: params.gitRepositoryId, reviewId: revModel.get('id'), state: 'queued' },
            limit: 5,
          })) as Model[];
          for (const inbox of inboxRows) {
            const payload = isPlainRecord(inbox.get('payload'))
              ? { ...(inbox.get('payload') as Record<string, unknown>) }
              : {};
            const instructions = appendVerdict(payload.instructions);
            if (instructions !== payload.instructions) await inbox.update({ payload: { ...payload, instructions } });
          }
        }
      }
    }

    if (
      this.hasAttr(GIT_REVIEW_REQUESTS_COLLECTION, 'headSha') &&
      this.hasAttr(GIT_REVIEW_REQUESTS_COLLECTION, 'payload')
    ) {
      const reqRepo = this.app.db.getRepository(GIT_REVIEW_REQUESTS_COLLECTION);
      const candidates = (await reqRepo.find({
        filter: {
          repositoryId: params.gitRepositoryId,
          ...(params.mrIid && this.hasAttr(GIT_REVIEW_REQUESTS_COLLECTION, 'mrIid') ? { mrIid: params.mrIid } : {}),
          headSha: params.commitSha,
        },
        limit: 10,
      })) as Model[];

      for (const reqModel of candidates) {
        if (reqModel.get('executionId')) continue;
        const payload = isPlainRecord(reqModel.get('payload'))
          ? { ...(reqModel.get('payload') as Record<string, unknown>) }
          : {};
        const instructions = appendVerdict(payload.instructions);
        if (instructions === payload.instructions) continue;
        payload.instructions = instructions;
        await reqModel.update({ payload });
        enriched += 1;
      }
    }

    return enriched;
  }

  async mergeRequestHead(gitRepositoryId: number, mrIid: number): Promise<string | null> {
    const auth = await this.resolveRepoAuth(gitRepositoryId);
    if (!auth?.pat) return null;
    const github = auth.provider === 'github';
    const url = github
      ? `${auth.apiBase}/repos/${auth.projectPath}/pulls/${mrIid}`
      : `${auth.apiBase}/projects/${auth.encodedProject}/merge_requests/${mrIid}`;
    const response = await this.fetchImpl(url, {
      headers: github ? { Authorization: `Bearer ${auth.pat}` } : { 'PRIVATE-TOKEN': auth.pat },
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isPlainRecord(body)) return null;
    const sha = github && isPlainRecord(body.head) ? body.head.sha : body.sha;
    return typeof sha === 'string' ? sha : null;
  }

  async listOpenMergeRequests(gitRepositoryId: number) {
    const auth = await this.resolveRepoAuth(gitRepositoryId);
    if (!auth?.pat) return [];
    const github = auth.provider === 'github';
    const url = github
      ? `${auth.apiBase}/repos/${auth.projectPath}/pulls?state=open&sort=updated&direction=desc`
      : `${auth.apiBase}/projects/${auth.encodedProject}/merge_requests?state=opened&order_by=updated_at&sort=desc`;
    const requests = new Map<
      number,
      { mrIid: number; sourceBranch: string; targetBranch: string; headSha: string; title: string }
    >();
    for (let page = 1; ; page++) {
      const response = await this.fetchImpl(`${url}&per_page=100&page=${page}`, {
        method: 'GET',
        headers: github
          ? { Authorization: `Bearer ${auth.pat}`, Accept: 'application/vnd.github+json' }
          : { 'PRIVATE-TOKEN': auth.pat, Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Failed to list open merge requests (HTTP ${response.status})`);
      const items: unknown = await response.json();
      if (!Array.isArray(items)) throw new Error('Invalid merge request list');
      const previousSize = requests.size;
      for (const item of items) {
        if (!isPlainRecord(item)) continue;
        const head = isPlainRecord(item.head) ? item.head : {};
        const base = isPlainRecord(item.base) ? item.base : {};
        const mrIid = Number(github ? item.number : item.iid);
        const sourceBranch = github ? head.ref : item.source_branch;
        const headSha = github ? head.sha : item.sha;
        if (!mrIid || !sourceBranch || !headSha || requests.has(mrIid)) continue;
        requests.set(mrIid, {
          mrIid,
          sourceBranch: String(sourceBranch),
          headSha: String(headSha),
          targetBranch: String((github ? base.ref : item.target_branch) || 'main'),
          title: String(item.title || ''),
        });
      }
      if (requests.size === previousSize || (items.length < 100 && !hasNextLinkHeader(response))) break;
    }
    return [...requests.values()];
  }
}
