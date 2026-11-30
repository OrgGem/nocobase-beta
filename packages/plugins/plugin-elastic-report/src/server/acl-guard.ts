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
import type { EsDataViewRecord, EsReportRecord } from '../shared/types';
import { extractCurrentUserId } from './services/ElasticReportService';

export function normalizeRoleList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      seen.add(item.trim());
    }
  }
  return Array.from(seen);
}

/**
 * Return ONLY the authenticated effective role(s) validated by NocoBase's auth/ACL
 * middleware (`ctx.state.currentRole` / `ctx.state.currentRoles`).
 * Never merge `currentUser.roles` or unvalidated `x-role` headers, so role-scoped
 * requests and API keys cannot escalate to dormant roles on the same user account.
 */
export function getEffectiveRoles(ctx?: Partial<Context>): string[] {
  const roles = new Set<string>();
  const state = ctx?.state as
    | {
        currentRole?: unknown;
        currentRoles?: unknown;
      }
    | undefined;

  if (typeof state?.currentRole === 'string' && state.currentRole.trim()) {
    roles.add(state.currentRole.trim());
  }
  if (Array.isArray(state?.currentRoles)) {
    for (const r of state.currentRoles) {
      if (typeof r === 'string' && r.trim()) {
        roles.add(r.trim());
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
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return false;
  }

  const roles = getEffectiveRoles(ctx);
  if (roles.includes('root') || roles.includes('admin')) {
    return true;
  }

  const aclLike = app.acl as unknown as {
    can?: (opts: { role: string; resource: string; action: string }) => unknown;
  };
  if (typeof aclLike?.can !== 'function') {
    return false;
  }

  if (roles.length === 0) {
    return Boolean(aclLike.can({ role: 'member', resource: SERVICE_RESOURCE, action: 'saveReport' }));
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

function matchesAllowedRoles(effectiveRoles: string[], allowedRoles?: string[] | null): boolean {
  const normalized = normalizeRoleList(allowedRoles);
  if (normalized.length === 0) {
    return true;
  }
  if (effectiveRoles.length === 0) {
    return false;
  }
  return effectiveRoles.some((role) => normalized.includes(role));
}

export function canAccessDataView(
  app: Application,
  ctx: Partial<Context> | undefined,
  dataView: Pick<EsDataViewRecord, 'allowedRoles'>,
): boolean {
  const userId = extractCurrentUserId(ctx);
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return false;
  }
  if (canManageReports(app, ctx)) {
    return true;
  }
  return matchesAllowedRoles(getEffectiveRoles(ctx), dataView.allowedRoles);
}

export function assertCanAccessDataView(
  app: Application,
  ctx: Partial<Context> | undefined,
  dataView: Pick<EsDataViewRecord, 'allowedRoles'>,
): void {
  assertAuthenticated(ctx);
  if (!canAccessDataView(app, ctx, dataView)) {
    const err = new Error('Permission denied: current role does not have access to this Data View') as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
}

export function canAccessReport(
  app: Application,
  ctx: Partial<Context> | undefined,
  report: Pick<EsReportRecord, 'published' | 'allowedRoles' | 'dataView'>,
  dataView?: Pick<EsDataViewRecord, 'allowedRoles'> | null,
): boolean {
  const userId = extractCurrentUserId(ctx);
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return false;
  }
  if (canManageReports(app, ctx)) {
    return true;
  }
  if (!report.published) {
    return false;
  }
  const effectiveRoles = getEffectiveRoles(ctx);
  if (!matchesAllowedRoles(effectiveRoles, report.allowedRoles)) {
    return false;
  }
  const targetDv = dataView ?? report.dataView;
  if (targetDv && !matchesAllowedRoles(effectiveRoles, targetDv.allowedRoles)) {
    return false;
  }
  return true;
}

export function assertCanAccessReport(
  app: Application,
  ctx: Partial<Context> | undefined,
  report: Pick<EsReportRecord, 'published' | 'allowedRoles' | 'dataView'>,
  dataView?: Pick<EsDataViewRecord, 'allowedRoles'> | null,
): void {
  assertAuthenticated(ctx);
  if (canManageReports(app, ctx)) {
    return;
  }
  if (!report.published) {
    const notFound = new Error('Report not found') as Error & { status?: number };
    notFound.status = 404;
    throw notFound;
  }
  if (!canAccessReport(app, ctx, report, dataView)) {
    const err = new Error('Permission denied: current role does not have access to this report') as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
}
