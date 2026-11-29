// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { getEffectiveActionParams } from '../repository-access';
import type { LegacyPostService } from '../services/legacy-post-service';

export interface TriggerArgs {
  flowId?: number | null;
  repositoryId: number;
  targetType: 'mr' | 'commit' | 'branch' | 'folder';
  mrIid?: number | null;
  commitSha?: string | null;
  branch?: string | null;
  folderPath?: string | null;
  headSha?: string | null;
  extraInstructions?: string;
  triggeredBy?: 'manual' | 'poll';
  eventType?: 'change_opened' | 'head_changed';
  userId?: number | string | null;
  actorRoles?: string[];
}

interface FlowRecordLike {
  get(attribute: string): unknown;
}

/**
 * Trigger an AI-driven code review for an MR / commit / branch / folder.
 * Delegates admission and queuing to the durable workflow-backed GitReviewService.
 */
export async function triggerReview(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const { flowId, repositoryId, targetType, mrIid, commitSha, branch, folderPath, extraInstructions } = params;

  if (!repositoryId) ctx.throw(400, 'repositoryId is required');
  if (!targetType) ctx.throw(400, 'targetType is required');
  if (targetType !== 'mr' && targetType !== 'commit' && targetType !== 'branch' && targetType !== 'folder') {
    ctx.throw(400, 'invalid targetType');
  }
  if (targetType === 'mr' && !mrIid) ctx.throw(400, 'mrIid is required for MR review');
  if (targetType === 'commit' && !commitSha) ctx.throw(400, 'commitSha is required for commit review');
  if (targetType === 'branch' && !branch) ctx.throw(400, 'branch is required for branch review');
  if (targetType === 'folder') {
    if (typeof folderPath !== 'string') ctx.throw(400, 'folderPath is required for folder review');
    if (folderPath.includes('..')) ctx.throw(400, 'Invalid folder path');
  }

  const userId = ctx.state?.currentUser?.id as number | string | undefined;
  try {
    const reviewId = await triggerReviewInternal(ctx.app, {
      flowId: flowId != null ? Number(flowId) : null,
      repositoryId: Number(repositoryId),
      targetType,
      mrIid: mrIid != null ? Number(mrIid) : null,
      commitSha: typeof commitSha === 'string' ? commitSha : null,
      branch: typeof branch === 'string' ? branch : null,
      folderPath: targetType === 'folder' && typeof folderPath === 'string' ? folderPath : null,
      extraInstructions: typeof extraInstructions === 'string' ? extraInstructions : undefined,
      triggeredBy: 'manual',
      userId,
      actorRoles: Array.isArray(ctx.state?.currentRoles)
        ? ctx.state.currentRoles.filter((role: unknown): role is string => typeof role === 'string')
        : [],
    });
    ctx.body = { success: true, data: { reviewId } };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error && error.message ? error.message : 'Failed to trigger review';
    const status =
      error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 400;
    const providerError = /^Git provider request failed \((\d+)\)$/.exec(errorMessage);
    ctx.throw(
      status,
      providerError
        ? ctx.t('Git provider request failed ({{status}})', { ns: 'plugin-git-manager', status: providerError[1] })
        : ctx.t(errorMessage, { ns: 'plugin-git-manager' }),
    );
  }
  await next();
}

/**
 * Programmatic entry point — used by manual action and by the MR poller.
 * Returns the reviewId of the admitted record.
 */
export async function triggerReviewInternal(app: Application, args: TriggerArgs): Promise<number> {
  const plugin = (app.pm.get('plugin-git-manager') || app.pm.get('git-manager')) as unknown as {
    reviewService?: { enqueue(input: TriggerArgs): Promise<number> };
  };
  if (!plugin?.reviewService) throw new Error('Git review workflow service is unavailable');
  return plugin.reviewService.enqueue(args);
}

/**
 * Mark a pre-cutover legacy review as approved and post its content to GitLab/GitHub as an MR note.
 */
function legacyPostContext(ctx: Context): { service: LegacyPostService; actor: number | string; roles: string[] } {
  const actor: unknown = ctx.state?.currentUser?.id;
  const roles: unknown = ctx.state?.currentRoles;
  if (
    (typeof actor !== 'string' && typeof actor !== 'number') ||
    !Array.isArray(roles) ||
    !roles.every((role) => typeof role === 'string')
  ) {
    ctx.throw(403, 'Permission denied');
  }
  const plugin = (ctx.app.pm.get('plugin-git-manager') || ctx.app.pm.get('git-manager')) as unknown as {
    legacyPostService?: LegacyPostService;
  };
  if (!plugin?.legacyPostService) ctx.throw(503, 'Git review workflow service is unavailable');
  return { service: plugin.legacyPostService, actor, roles };
}

async function legacyPostAction(ctx: Context, run: () => Promise<unknown>): Promise<void> {
  try {
    ctx.body = { success: true, data: await run() };
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 400;
    ctx.throw(
      status,
      ctx.t(error instanceof Error ? error.message : 'Failed to reconcile review publication', {
        ns: 'plugin-git-manager',
      }),
    );
  }
}

export async function reviewApprovePost(ctx: Context, next: () => Promise<void>) {
  const { reviewId, editedMarkdown, baseConfirmation } = getEffectiveActionParams(ctx);
  if (typeof reviewId !== 'string' && typeof reviewId !== 'number') ctx.throw(400, 'reviewId is required');
  const { service, actor, roles } = legacyPostContext(ctx);
  await legacyPostAction(ctx, () => service.approve(reviewId, actor, roles, editedMarkdown, baseConfirmation));
  await next();
}

export async function reviewLegacyPostStatus(ctx: Context, next: () => Promise<void>) {
  const { reviewId } = getEffectiveActionParams(ctx);
  if (typeof reviewId !== 'string' && typeof reviewId !== 'number') ctx.throw(400, 'reviewId is required');
  const { service, actor, roles } = legacyPostContext(ctx);
  await legacyPostAction(ctx, () => service.status(reviewId, actor, roles));
  await next();
}

export async function reviewLegacyRetryPost(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const { reviewId, confirmation, expectedAttempt, baseConfirmation } = params;
  if (typeof reviewId !== 'string' && typeof reviewId !== 'number') ctx.throw(400, 'reviewId is required');
  if (Object.prototype.hasOwnProperty.call(params, 'editedMarkdown')) {
    ctx.throw(400, ctx.t('Review content cannot change while publication is unresolved', { ns: 'plugin-git-manager' }));
  }
  if (confirmation !== 'OUTBOUND_POST_STOPPED') {
    ctx.throw(400, ctx.t('Outbound post stop confirmation is required', { ns: 'plugin-git-manager' }));
  }
  if (
    !Object.prototype.hasOwnProperty.call(params, 'expectedAttempt') ||
    (expectedAttempt !== null && typeof expectedAttempt !== 'string')
  ) {
    ctx.throw(400, ctx.t('Refresh publication status before recovery', { ns: 'plugin-git-manager' }));
  }
  const { service, actor, roles } = legacyPostContext(ctx);
  await legacyPostAction(ctx, () => service.retry(reviewId, actor, roles, expectedAttempt, baseConfirmation));
  await next();
}

export async function reviewLegacyReleaseHold(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const { reviewId, confirmation, expectedAttempt } = params;
  if (typeof reviewId !== 'string' && typeof reviewId !== 'number') ctx.throw(400, 'reviewId is required');
  if (confirmation !== 'OUTBOUND_POST_STOPPED') {
    ctx.throw(400, ctx.t('Outbound post stop confirmation is required', { ns: 'plugin-git-manager' }));
  }
  if (
    !Object.prototype.hasOwnProperty.call(params, 'expectedAttempt') ||
    (expectedAttempt !== null && typeof expectedAttempt !== 'string')
  ) {
    ctx.throw(400, ctx.t('Refresh publication status before recovery', { ns: 'plugin-git-manager' }));
  }
  const { service, actor, roles } = legacyPostContext(ctx);
  await legacyPostAction(ctx, async () => {
    await service.releaseHold(reviewId, actor, roles, expectedAttempt);
    return { reviewId };
  });
  await next();
}

/**
 * Reject a pending pre-cutover legacy review (do not post to GitLab/GitHub).
 */
export async function reviewReject(ctx: Context, next: () => Promise<void>) {
  const params = getEffectiveActionParams(ctx);
  const { reviewId, reason } = params;
  if (!reviewId || (typeof reviewId !== 'string' && typeof reviewId !== 'number')) {
    ctx.throw(400, 'reviewId is required');
  }

  const reviewsRepo = ctx.db.getRepository('gitCodeReviews');
  const review = await reviewsRepo.findOne({ filterByTk: reviewId });
  if (!review) ctx.throw(404, 'Review not found');
  const metadata = review.get('metadata') as { workflowManaged?: boolean } | null | undefined;
  if (metadata?.workflowManaged || (await ctx.db.getRepository('gitReviewInbox').findOne({ filter: { reviewId } }))) {
    ctx.throw(409, ctx.t('Use the workflow approval task for this review', { ns: 'plugin-git-manager' }));
  }

  const userId = ctx.state?.currentUser?.id as number | string | undefined;
  const [changed] = await ctx.db.getCollection('gitCodeReviews').model.update(
    {
      postStatus: 'rejected',
      approvedBy: userId ? String(userId) : null,
      approvedAt: new Date(),
      error: typeof reason === 'string' && reason ? `Rejected: ${reason}` : 'Rejected',
    },
    { where: { id: reviewId, status: 'completed', targetType: 'mr', postStatus: 'pending_approval' } },
  );
  if (changed !== 1) ctx.throw(409, 'Review is not awaiting approval');

  ctx.body = { success: true, data: { reviewId } };
  await next();
}

export async function reviewWorkflowRetryPost(ctx: Context, next: () => Promise<void>) {
  const { reviewId, confirmation } = getEffectiveActionParams(ctx);
  if (typeof reviewId !== 'string' && typeof reviewId !== 'number') ctx.throw(400, 'reviewId is required');
  if (confirmation != null && confirmation !== 'OUTBOUND_POST_STOPPED') {
    ctx.throw(400, ctx.t('Invalid publication confirmation', { ns: 'plugin-git-manager' }));
  }
  const actor = ctx.state?.currentUser?.id as number | string | undefined;
  const roles = ctx.state?.currentRoles;
  if (!actor || !Array.isArray(roles) || !roles.every((role: unknown): role is string => typeof role === 'string')) {
    ctx.throw(403, 'Permission denied');
  }
  const plugin = (ctx.app.pm.get('plugin-git-manager') || ctx.app.pm.get('git-manager')) as unknown as {
    reviewService?: {
      retryPost(id: number | string, user: number | string, roles: string[], allowResend: boolean): Promise<unknown>;
    };
  };
  if (!plugin?.reviewService) ctx.throw(503, 'Git review workflow service is unavailable');
  try {
    const result = await plugin.reviewService.retryPost(
      reviewId,
      actor,
      roles,
      confirmation === 'OUTBOUND_POST_STOPPED',
    );
    ctx.body = { success: true, data: result };
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 400;
    ctx.throw(
      status,
      ctx.t(error instanceof Error ? error.message : 'Failed to reconcile review publication', {
        ns: 'plugin-git-manager',
      }),
    );
  }
  await next();
}

type BackgroundReviewRoleRepository = {
  find(input: { filter?: { userId: number | string }; raw: true }): Promise<unknown>;
};

type BackgroundReviewRoleDatabase = {
  getRepository(name: 'users.roles' | 'rolesUsers', sourceKey?: number | string): BackgroundReviewRoleRepository;
};

export async function resolveBackgroundReviewRoles(
  db: BackgroundReviewRoleDatabase,
  userId?: number | string | null,
): Promise<string[]> {
  if (!userId) return ['admin'];

  try {
    const roles = await db.getRepository('users.roles', userId).find({ raw: true });
    const roleNames = (Array.isArray(roles) ? roles : [])
      .map((role: unknown) => (role && typeof role === 'object' ? (role as { name?: unknown }).name : undefined))
      .filter((name: unknown): name is string => typeof name === 'string' && !!name);
    if (roleNames.length) return roleNames;
  } catch {
    // Fall back to the through table below for apps where the association repository is unavailable in background contexts.
  }

  try {
    const mappings = await db.getRepository('rolesUsers').find({
      filter: { userId },
      raw: true,
    });
    const roleNames = (Array.isArray(mappings) ? mappings : [])
      .map((mapping: unknown) =>
        mapping && typeof mapping === 'object' ? (mapping as { roleName?: unknown }).roleName : undefined,
      )
      .filter((name: unknown): name is string => typeof name === 'string' && !!name);
    if (roleNames.length) return roleNames;
  } catch {
    // The manual actor must not inherit an administrative fallback.
  }

  throw new Error('Unable to resolve roles for review actor');
}

/* ───────── Flow matching helpers ───────── */

/**
 * Guard against ReDoS by limiting regex length and wrapping execution in a try-catch.
 * Fail-closed: an invalid or oversized pattern means "no branch matches", preventing accidental auto-posts.
 */
const MAX_BRANCH_FILTER_LENGTH = 200;
const loggedBadFilters = new Set<string>();

function warnInvalidBranchFilter(filter: string, reason: string) {
  if (loggedBadFilters.has(filter)) return;
  loggedBadFilters.add(filter);
  console.warn(
    `[plugin-git-manager] branchFilter rejected (${reason}): ${JSON.stringify(
      filter,
    )}. Flow will not match any branch.`,
  );
}

export function branchMatches(flow: FlowRecordLike, branch: string): boolean {
  const filter = flow.get('branchFilter') as string | null;
  if (!filter) return true;
  if (filter.length > MAX_BRANCH_FILTER_LENGTH) {
    warnInvalidBranchFilter(filter, `too long (>${MAX_BRANCH_FILTER_LENGTH} chars)`);
    return false;
  }
  try {
    return new RegExp(filter).test(branch);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    warnInvalidBranchFilter(filter, `invalid regex: ${message}`);
    return false;
  }
}

export function pickFlowMatchingBranch<T extends FlowRecordLike>(flows: T[], branch?: string): T | null {
  if (!flows?.length) return null;
  if (!branch) return flows[0];
  for (const flow of flows) {
    if (branchMatches(flow, branch)) return flow;
  }
  return null;
}
