/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { REPORTS_COLLECTION, SERVICE_RESOURCE } from '../shared/constants';
import { extractCurrentUserId } from './services/ElasticReportService';

function getCurrentRoles(ctx?: Partial<Context>): string[] {
  const roles = new Set<string>();
  const state = ctx?.state as
    | {
        currentRole?: unknown;
        currentRoles?: unknown;
        currentUser?: { roles?: Array<{ name?: string } | string> };
      }
    | undefined;

  if (typeof state?.currentRole === 'string' && state.currentRole.trim()) {
    roles.add(state.currentRole.trim());
  }
  if (Array.isArray(state?.currentRoles)) {
    for (const r of state.currentRoles) {
      if (typeof r === 'string' && r.trim()) roles.add(r.trim());
    }
  }
  const headerRole = ctx?.request?.headers?.['x-role'];
  if (typeof headerRole === 'string' && headerRole.trim()) {
    roles.add(headerRole.trim());
  }
  if (Array.isArray(state?.currentUser?.roles)) {
    for (const r of state.currentUser.roles) {
      if (typeof r === 'string' && r.trim()) roles.add(r.trim());
      else if (r && typeof r === 'object' && typeof r.name === 'string' && r.name.trim()) {
        roles.add(r.name.trim());
      }
    }
  }
  return Array.from(roles);
}

export function assertAuthenticated(ctx?: Partial<Context>): void {
  const userId = extractCurrentUserId(ctx);
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    const err = new Error('Authentication required') as Error & { status?: number };
    err.status = 401;
    throw err;
  }
}

export function canManageReports(app: Application, ctx?: Partial<Context>): boolean {
  const userId = extractCurrentUserId(ctx);
  if (userId === undefined || userId === null) {
    return false;
  }

  const roles = getCurrentRoles(ctx);
  if (roles.includes('root') || roles.includes('admin')) {
    return true;
  }

  if (roles.length === 0) {
    // When invoked from an internal authenticated session that has not narrowed `x-role`,
    // defer to whether `acl` explicitly restricts `saveReport`.
    const aclLike = app.acl as unknown as {
      can?: (opts: { role: string; resource: string; action: string }) => unknown;
    };
    if (typeof aclLike?.can !== 'function') {
      return true;
    }
    return Boolean(aclLike.can({ role: 'member', resource: SERVICE_RESOURCE, action: 'saveReport' }));
  }

  const aclLike = app.acl as unknown as {
    can?: (opts: { role: string; resource: string; action: string }) => unknown;
  };
  if (typeof aclLike?.can !== 'function') {
    return false;
  }

  return roles.some(
    (role) =>
      Boolean(aclLike.can({ role, resource: SERVICE_RESOURCE, action: 'saveReport' })) ||
      Boolean(aclLike.can({ role, resource: REPORTS_COLLECTION, action: 'create' })),
  );
}

export function assertCanManageReports(app: Application, ctx?: Partial<Context>): void {
  assertAuthenticated(ctx);
  if (!canManageReports(app, ctx)) {
    const err = new Error('Permission denied: Elastic Report management access is required') as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
}
