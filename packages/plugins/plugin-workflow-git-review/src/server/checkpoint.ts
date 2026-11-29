// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import { getExecutionLockKey, JOB_STATUS, type default as WorkflowPlugin } from '@nocobase/plugin-workflow';
import { isRecord, type ID, type ReviewContext } from './contracts';
import { withOwnedRequest } from './ownership';
import type { SafeNode } from './safe-graph';

function validId(value: unknown): value is ID {
  return typeof value === 'string' || typeof value === 'number';
}

/** Atomically verify review settlement/approvers and claim `gr_result` so `Processor` + `ManualInstruction` create jobs/tasks once. */
export async function claimReviewResultStep(
  workflow: WorkflowPlugin,
  executionId: ID,
  nodes: SafeNode[],
  context: ReviewContext,
  markdown: string,
  fingerprint: string,
): Promise<boolean> {
  const resultNode = nodes.find((node) => node.type === 'git-review-result');
  const manual = nodes.find((node) => node.type === 'manual');
  if (!resultNode) throw new Error('Review result node is missing');
  const claimed = await withOwnedRequest(workflow, context.requestId, executionId, async (request, transaction) => {
    if (!request.get('aiSettled') || request.get('resultFingerprint') !== fingerprint)
      throw new Error('Review result is not settled');
    const Job = workflow.db.getCollection('jobs').model;
    const resultJobs = await Job.findAll({
      where: { executionId, nodeId: resultNode.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (resultJobs.length > 1) throw new Error('Review result checkpoint is duplicated');
    if (resultJobs.length === 1) {
      const stored: unknown = resultJobs[0].get('result');
      if (
        resultJobs[0].get('status') !== JOB_STATUS.RESOLVED ||
        !isRecord(stored) ||
        stored.fingerprint !== fingerprint ||
        stored.markdown !== markdown
      )
        throw new Error('Review result checkpoint changed');
      return false;
    }
    if (manual) {
      const contextJob = await Job.findOne({
        where: { executionId, nodeId: nodes[0].id, status: JOB_STATUS.RESOLVED },
        transaction,
      });
      const contextResult: unknown = contextJob?.get('result');
      const assignees: unknown = isRecord(contextResult) ? contextResult.approverIds : null;
      if (!Array.isArray(assignees) || !assignees.every(validId)) throw new Error('Review approvers are invalid');
      const unique = Array.from(new Map(assignees.map((item) => [String(item), item])).values());
      if (context.targetType === 'mr' && context.postMode === 'manual' && !unique.length)
        throw new Error('Review approvers are missing');
      const manualJobCount = await Job.count({ where: { executionId, nodeId: manual.id }, transaction });
      const taskCount = await workflow.db.getCollection('workflowManualTasks').model.count({
        where: { executionId, nodeId: manual.id },
        transaction,
      });
      if (manualJobCount > 0 || taskCount > 0) return false;
    }
    const existingClaims = request.get('llmClaims');
    if (existingClaims != null && !isRecord(existingClaims)) throw new Error('Invalid review LLM claims');
    const claims = existingClaims ?? {};
    if (Object.prototype.hasOwnProperty.call(claims, String(resultNode.id))) return false;
    await request.update({ llmClaims: { ...claims, [String(resultNode.id)]: String(executionId) } }, { transaction });
    return true;
  });
  if (claimed === null) throw new Error('Review execution lost ownership');
  return claimed;
}

/** Verify confirmed post/skip receipt and claim `gr_publish` once so `Processor` records the final job natively. */
export async function claimPublishStep(
  workflow: WorkflowPlugin,
  requestId: ID,
  executionId: ID,
  nodeId: ID,
  fingerprint: string,
  postMode: string,
  status: 'posted' | 'skipped',
): Promise<boolean> {
  const claimed = await withOwnedRequest(workflow, requestId, executionId, async (request, transaction) => {
    if (!request.get('aiSettled') || request.get('resultFingerprint') !== fingerprint || request.get('postClaim'))
      throw new Error('Review publication is not settled');
    const review = await workflow.db.getCollection('gitCodeReviews').model.findOne({
      where: { id: request.get('reviewId') },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const markdown = review?.get('reviewMarkdown');
    if (
      !review ||
      typeof markdown !== 'string' ||
      createHash('sha256').update(markdown, 'utf8').digest('hex') !== fingerprint ||
      review.get('postStatus') !== status ||
      (status === 'posted' && review.get('postedNoteId') == null)
    )
      throw new Error('Review publication receipt is unavailable');
    const Job = workflow.db.getCollection('jobs').model;
    const existing = await Job.findAll({
      where: { executionId, nodeId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing.length > 1) throw new Error('Review publication checkpoint is duplicated');
    if (existing.length === 1) {
      const saved = existing[0].get('result');
      if (
        existing[0].get('status') !== JOB_STATUS.RESOLVED ||
        !isRecord(saved) ||
        saved.fingerprint !== fingerprint ||
        saved.postMode !== postMode
      )
        throw new Error('Review publication checkpoint changed');
      return false;
    }
    const existingClaims = request.get('llmClaims');
    if (existingClaims != null && !isRecord(existingClaims)) throw new Error('Invalid review LLM claims');
    const claims = existingClaims ?? {};
    if (Object.prototype.hasOwnProperty.call(claims, String(nodeId))) return false;
    await request.update({ llmClaims: { ...claims, [String(nodeId)]: String(executionId) } }, { transaction });
    return true;
  });
  if (claimed === null) throw new Error('Review execution lost ownership');
  return claimed;
}

/** Resume settled result/manual/publish jobs through `workflow.resume` if a queue handoff or process exit interrupted continuation. */
export async function reconcileReviewCheckpoints(
  workflow: WorkflowPlugin,
  requestId: ID,
  executionId: ID,
): Promise<void> {
  const jobs = await workflow.db.getRepository('jobs').find({
    filter: { executionId, status: [JOB_STATUS.RESOLVED, JOB_STATUS.REJECTED] },
    fields: ['id', 'nodeId', 'executionId', 'status'],
  });
  for (const job of jobs) {
    const lock = await workflow.app.lockManager.tryAcquire(getExecutionLockKey(executionId), 60_000);
    await lock.runExclusive(async () => {
      const ready = await withOwnedRequest(workflow, requestId, executionId, async (request, transaction) => {
        const node = await workflow.db.getCollection('flow_nodes').model.findOne({
          where: { id: job.nodeId, workflowId: request.get('workflowId') },
          transaction,
        });
        const nodeType = node ? String(node.get('type')) : '';
        if (!node || !['git-review-result', 'manual', 'git-review-publish'].includes(nodeType)) return false;
        const saved = await workflow.db.getCollection('jobs').model.findOne({
          where: { id: job.id, executionId, nodeId: job.nodeId },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!saved || ![JOB_STATUS.RESOLVED, JOB_STATUS.REJECTED].some((status) => status === saved.get('status')))
          return false;
        const review = await workflow.db.getCollection('gitCodeReviews').model.findOne({
          where: { id: request.get('reviewId') },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (
          !review ||
          request.get('postClaim') ||
          ['posting', 'post_unknown', 'post_failed', 'retrying'].includes(String(review.get('postStatus')))
        )
          return false;
        if (nodeType === 'git-review-publish') {
          const savedResult: unknown = saved.get('result');
          const status = review.get('postStatus');
          return (
            saved.get('status') === JOB_STATUS.RESOLVED &&
            isRecord(savedResult) &&
            savedResult.fingerprint === request.get('resultFingerprint') &&
            (status === 'skipped' || (status === 'posted' && review.get('postedNoteId') != null))
          );
        }
        if (nodeType === 'manual' && saved.get('status') === JOB_STATUS.REJECTED) {
          return true;
        }
        const downstreamId = node.get('downstreamId');
        if (downstreamId == null) return false;
        const downstream = await workflow.db.getCollection('flow_nodes').model.findOne({
          where: { id: downstreamId, workflowId: request.get('workflowId') },
          transaction,
        });
        const downstreamType = downstream ? String(downstream.get('type')) : '';
        if (!downstream || !['manual', 'git-review-publish'].includes(downstreamType)) return false;
        const nextJob = await workflow.db.getCollection('jobs').model.findOne({
          where: { executionId, nodeId: downstreamId },
          transaction,
        });
        if (nextJob) return false;
        if (downstreamType === 'manual') {
          const taskCount = await workflow.db.getCollection('workflowManualTasks').model.count({
            where: { executionId, nodeId: downstreamId },
            transaction,
          });
          return taskCount === 0;
        }
        const existingClaims = request.get('llmClaims');
        if (isRecord(existingClaims) && Object.prototype.hasOwnProperty.call(existingClaims, String(downstreamId))) {
          const nextClaims = { ...existingClaims };
          delete nextClaims[String(downstreamId)];
          await request.update({ llmClaims: nextClaims }, { transaction });
        }
        return true;
      });
      if (!ready) return;
      const saved = await workflow.db.getRepository('jobs').findOne({ filterByTk: job.id });
      if (saved) await workflow.resume(saved);
    }, 60_000);
  }
}
