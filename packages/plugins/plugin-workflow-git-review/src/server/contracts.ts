// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';

export type ID = string | number;
export type PostMode = 'auto' | 'manual' | 'disabled';
export type ReviewContext = {
  requestId: ID;
  reviewId: ID;
  repositoryId: ID;
  userId: ID;
  targetType: string;
  mrIid?: number | null;
  headSha: string;
  baseSha?: string;
  branch?: string;
  folderPath?: string;
  diff: string;
  evidence?: string;
  coverage: { complete: boolean; limitations: string[] };
  instructions?: string;
  postMode: PostMode;
};

export interface ReviewService {
  claim(requestId: ID, executionId: ID): Promise<boolean>;
  prepareContext(requestId: ID, executionId: ID, mode?: 'evidence' | 'saved'): Promise<ReviewContext>;
  saveResult(requestId: ID, executionId: ID, markdown: string): Promise<string>;
  markAISettled(requestId: ID, executionId: ID): Promise<void>;
  publish(
    requestId: ID,
    executionId: ID,
    approvedFingerprint: string,
  ): Promise<{ status: 'posted' | 'skipped' | 'in_progress' }>;
  onExecutionStatus(executionId: ID, status: number): Promise<void>;
  reconcile(): Promise<void>;
}

export function reviewService(app: Application): ReviewService {
  const plugin = (app.pm.get('plugin-git-manager') || app.pm.get('git-manager')) as unknown as
    | { reviewService?: ReviewService }
    | undefined;
  if (!plugin?.reviewService) {
    throw new Error('Git Manager review service is unavailable');
  }
  return plugin.reviewService;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type PermissionResult = { params?: { filter?: unknown } } | null;

export interface RepositoryAclLike {
  can(input: {
    roles?: string[];
    role?: string;
    resource: string;
    action: string;
  }): Promise<PermissionResult> | PermissionResult;
}

function scopeMatchesRepository(filter: unknown, repositoryId: unknown): boolean | undefined {
  if (filter == null) return true;
  if (!isRecord(filter)) return undefined;
  const keys = Object.keys(filter);
  if (!keys.length) return true;
  const operator = keys.find((key) => key === '$and' || key === '$or');
  if (operator) {
    const operands = filter[operator];
    if (keys.length !== 1 || !Array.isArray(operands)) return undefined;
    const branches = operands.map((branch: unknown) => scopeMatchesRepository(branch, repositoryId));
    if (branches.some((branch: boolean | undefined) => branch === undefined)) return undefined;
    return operator === '$and' ? branches.every(Boolean) : branches.some(Boolean);
  }
  if (keys.length !== 1 || !('id' in filter)) return undefined;
  const match = (id: unknown) => repositoryId != null && String(id) === String(repositoryId);
  const condition = filter.id;
  if (typeof condition === 'string' || typeof condition === 'number') return match(condition);
  if (!isRecord(condition) || Object.keys(condition).length !== 1) return undefined;
  if (typeof condition.$eq === 'string' || typeof condition.$eq === 'number') return match(condition.$eq);
  if (Array.isArray(condition.$in) && condition.$in.every((id) => typeof id === 'string' || typeof id === 'number')) {
    return condition.$in.some(match);
  }
  return undefined;
}

export function scopeAllowsRepository(filter: unknown, repositoryId: unknown): boolean {
  return scopeMatchesRepository(filter, repositoryId) === true;
}

export async function hasRepositoryAccess(input: {
  acl?: RepositoryAclLike;
  roles: string[];
  repositoryId: ID;
  action?: string;
}): Promise<boolean> {
  if (input.roles.includes('root')) return true;
  if (!input.acl || typeof input.acl.can !== 'function') return false;
  const permission = await input.acl.can({
    roles: input.roles,
    resource: 'gitManager',
    action: input.action || 'fileContent',
  });
  return Boolean(permission && scopeAllowsRepository(permission.params?.filter, input.repositoryId));
}
