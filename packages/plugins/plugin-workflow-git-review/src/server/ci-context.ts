// SPDX-License-Identifier: Apache-2.0

import { HumanMessage, type BaseMessage } from '@langchain/core/messages';
import type { Database, Model } from '@nocobase/database';
import { isRecord, type ID } from './contracts';

function normalizeSha(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function lookupVerifiedCiSummary(
  db: Pick<Database, 'getCollection' | 'getRepository'> | undefined,
  repositoryId: ID | null | undefined,
  headSha: string | null | undefined,
): Promise<string> {
  const sha = normalizeSha(headSha);
  if (!db || repositoryId == null || !sha) return '';
  if (typeof db.getCollection !== 'function' || !db.getCollection('ciGateRuns')) {
    return '';
  }

  try {
    const gateRepo = db.getRepository('ciGateRuns');
    const candidates = (await gateRepo.find({
      filter: {
        gitRepositoryId: repositoryId,
        commitSha: sha,
      },
      sort: ['-id'],
      limit: 5,
    })) as Model[];

    const matched = candidates.find((row) => {
      const rowRepoId = row.get('gitRepositoryId');
      const rowSha = normalizeSha(row.get('commitSha'));
      const verdict = row.get('testVerdict');
      return (
        rowRepoId != null &&
        String(rowRepoId) === String(repositoryId) &&
        rowSha === sha &&
        typeof verdict === 'string' &&
        verdict.trim().length > 0
      );
    });

    if (!matched) return '';

    const gateId = String(matched.get('id') ?? '');
    const testVerdict = String(matched.get('testVerdict') || '').trim();
    const reasonCode = matched.get('verdictReasonCode') ? String(matched.get('verdictReasonCode')).trim() : '';
    const approvalState = matched.get('approvalState') ? String(matched.get('approvalState')).trim() : 'not_required';
    const deployOutcome = matched.get('deployOutcome') ? String(matched.get('deployOutcome')).trim() : 'not_applicable';
    const triage = isRecord(matched.get('triageResult')) ? matched.get('triageResult') : null;
    const triageNote =
      triage && typeof triage.classification === 'string'
        ? `; triage=${triage.classification}${
            typeof triage.rootCause === 'string' && triage.rootCause ? ` (${triage.rootCause.slice(0, 240)})` : ''
          }`
        : '';

    return `[NocoBase CI Verdict on ${sha.slice(
      0,
      8,
    )}] (commit=${sha}, gateRunId=${gateId}): testVerdict=${testVerdict}${
      reasonCode ? ` [${reasonCode}]` : ''
    }, approvalState=${approvalState}, deployOutcome=${deployOutcome}${triageNote}`;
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
): Promise<{ repositoryId: ID; headSha: string } | null> {
  if (!db || typeof db.getCollection !== 'function') return null;

  if (db.getCollection('jobs')) {
    try {
      const contextJob = (await db.getRepository('jobs').findOne({
        filter: { executionId, nodeKey: 'gr_context', status: 1 },
      })) as Model | null;
      const res = contextJob ? contextJob.get('result') : null;
      if (isRecord(res) && res.repositoryId != null && typeof res.headSha === 'string' && res.headSha.trim()) {
        return { repositoryId: res.repositoryId as ID, headSha: res.headSha.trim() };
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
          return { repositoryId: repoId as ID, headSha: sha };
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
