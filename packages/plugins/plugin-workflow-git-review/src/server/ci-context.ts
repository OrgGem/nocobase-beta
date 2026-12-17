// SPDX-License-Identifier: Apache-2.0

import { HumanMessage, type BaseMessage } from '@langchain/core/messages';
import type { Database, Model } from '@nocobase/database';
import { isRecord, type ID } from './contracts';

function normalizeSha(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

interface ReviewScope {
  targetType?: string;
  mrIid?: number | null;
  branch?: string | null;
}

function gateSummary(matched: Model, sha: string): string {
  const gateId = String(matched.get('id') ?? '');
  const testVerdict = String(matched.get('testVerdict') || '').trim() || 'unavailable';
  const reasonCode = matched.get('verdictReasonCode') ? String(matched.get('verdictReasonCode')).trim() : '';
  const approvalState = matched.get('approvalState') ? String(matched.get('approvalState')).trim() : 'not_required';
  const deployOutcome = matched.get('deployOutcome') ? String(matched.get('deployOutcome')).trim() : 'not_applicable';
  const triage = matched.get('triageResult');
  const triageNote =
    isRecord(triage) && typeof triage.classification === 'string'
      ? `; triage=${triage.classification}${
          typeof triage.rootCause === 'string' && triage.rootCause ? ` (${triage.rootCause.slice(0, 240)})` : ''
        }`
      : '';

  const scope = ['pipelineId', 'eventType', 'mrIid', 'state', 'commitStatusState']
    .filter((field) => matched.get(field) != null)
    .map((field) => `${field}=${matched.get(field)}`);
  return `[NocoBase CI Verdict on ${sha.slice(0, 8)}] (commit=${sha}, gateRunId=${gateId}): testVerdict=${testVerdict}${
    reasonCode ? ` [${reasonCode}]` : ''
  }, approvalState=${approvalState}, deployOutcome=${deployOutcome}${
    scope.length ? ', ' + scope.join(', ') : ''
  }${triageNote}`;
}

export async function lookupVerifiedCiSummary(
  db: Pick<Database, 'getCollection' | 'getRepository'> | undefined,
  repositoryId: ID | null | undefined,
  headSha: string | null | undefined,
  scope: ReviewScope = {},
): Promise<string> {
  const sha = normalizeSha(headSha);
  if (!db || repositoryId == null || !sha) return '';
  if (typeof db.getCollection !== 'function' || !db.getCollection('ciGateRuns')) return '';

  const isMr = scope.targetType === 'mr' || scope.mrIid != null;
  if (isMr && (!Number.isSafeInteger(scope.mrIid) || Number(scope.mrIid) < 1)) return '';
  const branch = !isMr && scope.targetType === 'branch' ? scope.branch : undefined;
  const events = isMr
    ? ['merge_request']
    : scope.targetType
      ? ['push', 'pre_deploy_gate']
      : ['merge_request', 'push', 'pre_deploy_gate'];
  try {
    const candidates = (await db.getRepository('ciGateRuns').find({
      filter: {
        gitRepositoryId: repositoryId,
        commitSha: sha,
        eventType: { $in: events },
        ...(isMr ? { mrIid: scope.mrIid } : {}),
        ...(branch ? { branch } : {}),
      },
      fields: [
        'id',
        'pipelineId',
        'gitRepositoryId',
        'commitSha',
        'eventType',
        'mrIid',
        'branch',
        'state',
        'testVerdict',
        'verdictReasonCode',
        'approvalState',
        'deployOutcome',
        'commitStatusState',
        'triageResult',
      ],
      sort: ['-id'],
    })) as Model[];

    // A newer pending or canceled attempt supersedes a previous result on that pipeline only.
    const latest = new Map<string, Model>();
    for (const row of candidates) {
      const event = String(row.get('eventType') || '');
      if (String(row.get('gitRepositoryId')) !== String(repositoryId) || normalizeSha(row.get('commitSha')) !== sha)
        continue;
      if ((event || scope.targetType || isMr) && !events.includes(event)) continue;
      if (isMr && Number(row.get('mrIid')) !== scope.mrIid) continue;
      if (branch && row.get('branch') !== branch) continue;
      const key = JSON.stringify([row.get('pipelineId'), event, row.get('mrIid'), row.get('branch')]);
      if (!latest.has(key)) latest.set(key, row);
    }
    return Array.from(latest.values(), (row) => gateSummary(row, sha)).join('\n');
  } catch {
    return '';
  }
}

export function mergeVerifiedCiInstructions(existing: string | undefined, ciSummary: string, headSha: string): string {
  const base = typeof existing === 'string' ? existing : '';
  const summary = ciSummary.trim();
  if (!summary) return base;
  const marker = `[NocoBase CI Verdict on ${normalizeSha(headSha).slice(0, 8)}]`;
  if (base.includes(marker) || base.includes(`commit=${normalizeSha(headSha)}`)) {
    return base;
  }
  return base.trim() ? `${base}\n\n${summary}` : summary;
}

export async function resolveExecutionReviewTarget(
  db: Pick<Database, 'getCollection' | 'getRepository'> | undefined,
  executionId: ID,
  requestId: ID | null,
): Promise<(ReviewScope & { repositoryId: ID; headSha: string }) | null> {
  if (!db || typeof db.getCollection !== 'function') return null;

  if (db.getCollection('jobs')) {
    try {
      const contextJob = (await db.getRepository('jobs').findOne({
        filter: { executionId, nodeKey: 'gr_context', status: 1 },
      })) as Model | null;
      const res = contextJob ? contextJob.get('result') : null;
      if (isRecord(res) && res.repositoryId != null && typeof res.headSha === 'string' && res.headSha.trim()) {
        return {
          repositoryId: res.repositoryId as ID,
          headSha: res.headSha.trim(),
          targetType: typeof res.targetType === 'string' ? res.targetType : undefined,
          mrIid: res.mrIid != null ? Number(res.mrIid) : null,
          branch: typeof res.branch === 'string' ? res.branch : null,
        };
      }
    } catch {
      // Fall back to gitReviewRequests -> gitCodeReviews lookup below.
    }
  }

  if (requestId != null && db.getCollection('gitReviewRequests') && db.getCollection('gitCodeReviews')) {
    try {
      const req = (await db.getRepository('gitReviewRequests').findOne({ filterByTk: requestId })) as Model | null;
      const repoId = req?.get('repositoryId');
      const reviewId = req?.get('reviewId');
      if (repoId != null && reviewId != null) {
        const review = (await db.getRepository('gitCodeReviews').findOne({ filterByTk: reviewId })) as Model | null;
        const sha = normalizeSha(review?.get('headSha')) || normalizeSha(review?.get('commitSha'));
        if (sha) {
          return {
            repositoryId: repoId as ID,
            headSha: sha,
            targetType: String(review?.get('targetType') || ''),
            mrIid: review?.get('mrIid') != null ? Number(review.get('mrIid')) : null,
            branch: String(review?.get('branch') || ''),
          };
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function appendVerifiedCiToMessages(messages: BaseMessage[], ciSummary: string, headSha: string): BaseMessage[] {
  const summary = ciSummary.trim();
  const sha = normalizeSha(headSha);
  if (!summary || !sha || messages.length === 0) return messages;

  const marker = `[NocoBase CI Verdict on ${sha.slice(0, 8)}]`;
  const alreadyPresent = messages.some((msg) => {
    const text = typeof msg.content === 'string' ? msg.content : '';
    return text.includes(marker) || text.includes(`commit=${sha}`);
  });
  if (alreadyPresent) return messages;

  const updated = [...messages];
  for (let idx = updated.length - 1; idx >= 0; idx -= 1) {
    const candidate = updated[idx];
    if (candidate instanceof HumanMessage && typeof candidate.content === 'string') {
      updated[idx] = new HumanMessage(candidate.content ? `${candidate.content}\n\n${summary}` : summary);
      return updated;
    }
  }
  updated.push(new HumanMessage(summary));
  return updated;
}
