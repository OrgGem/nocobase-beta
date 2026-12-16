/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { RESERVED_PG_SCHEMAS } from '../constants';
import type { TestManagerRouteAppLike } from '../runtime-context';
import type { TestTenantRecord } from '../types';

export function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

export function errorText(error: unknown): string {
  const resp = (error as { response?: { data?: { errors?: Array<{ message?: string }> } } })?.response;
  const serverMessage = resp?.data?.errors?.[0]?.message;
  if (serverMessage) return serverMessage;
  return error instanceof Error ? error.message : String(error);
}

export function formatJson(value: unknown): string {
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Parses a JSON text field; empty input yields the fallback. Throws with a readable message on invalid JSON. */
export function parseJsonText<T>(raw: unknown, fallback: T): T {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return fallback;
  if (typeof raw !== 'string') return raw as T;
  return JSON.parse(raw) as T;
}

type NocoBaseRuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

function getRuntimeWindow(): NocoBaseRuntimeWindow | undefined {
  return typeof window !== 'undefined' ? (window as NocoBaseRuntimeWindow) : undefined;
}

function normalizeRootRelativePath(value = '/'): string {
  const normalized = `/${String(value || '/').trim() || '/'}`.replace(/\/{2,}/g, '/');
  return normalized !== '/' && normalized.endsWith('/') ? normalized.replace(/\/+$/g, '') : normalized;
}

function normalizePublicPath(value = '/'): string {
  const normalized = normalizeRootRelativePath(value);
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
}

function isPathnameInsideBasePath(pathname: string, basePath: string): boolean {
  const normalizedPathname = normalizeRootRelativePath(pathname);
  const trimmedBasePath = normalizePublicPath(basePath).replace(/\/+$/g, '') || '/';
  if (trimmedBasePath === '/') {
    return true;
  }
  return normalizedPathname === trimmedBasePath || normalizedPathname.startsWith(`${trimmedBasePath}/`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getInjectedModernPrefix(): string {
  const raw = getRuntimeWindow()?.__nocobase_modern_client_prefix__?.trim();
  return raw ? raw.replace(/^\/+|\/+$/g, '') : '';
}

function stripModernPrefix(publicPath?: string): string {
  const normalized = normalizePublicPath(publicPath);
  const prefix = getInjectedModernPrefix() || 'v';
  const suffixPattern = new RegExp(`/${escapeRegExp(prefix)}/?$`);
  return normalizePublicPath(normalized.replace(suffixPattern, '/'));
}

function joinBaseAndPath(base: string, path: string): string {
  const normalizedBase = base.replace(/\/+$/, '');
  const normalizedPath = `/${path.replace(/^\/+/, '')}`;
  return normalizedBase ? `${normalizedBase}${normalizedPath}` : normalizedPath;
}

function isModernWorkflowRuntime(app?: TestManagerRouteAppLike | null): boolean {
  const win = getRuntimeWindow();
  const prefix = getInjectedModernPrefix();
  if (!win) {
    return Boolean(prefix);
  }
  const pathname = win.location?.pathname ?? '';
  if (typeof win.__nocobase_public_path__ === 'string') {
    if (!prefix || !pathname) {
      return false;
    }
    const configuredPublicPath = win.__nocobase_public_path__.trim();
    if (configuredPublicPath && normalizePublicPath(configuredPublicPath).endsWith(`/${prefix}/`)) {
      return isPathnameInsideBasePath(pathname, configuredPublicPath);
    }
    return false;
  }
  if (prefix) {
    return Boolean(pathname) && isPathnameInsideBasePath(pathname, normalizePublicPath(prefix));
  }
  const basename = app?.router?.getBasename?.();
  if (basename === '/v' || basename?.startsWith('/v/')) {
    return true;
  }
  return pathname === '/v' || pathname.startsWith('/v/');
}

export function resolveWorkflowHref(
  type: 'workflow' | 'execution',
  id: string | number,
  app?: TestManagerRouteAppLike | null,
): string {
  const encodedId = encodeURIComponent(String(id));
  const segment = type === 'workflow' ? 'workflows' : 'executions';
  const win = getRuntimeWindow();
  if (isModernWorkflowRuntime(app)) {
    const prefix = getInjectedModernPrefix() || 'v';
    const base =
      app?.router?.getBasename?.() || app?.getPublicPath?.() || win?.__nocobase_public_path__ || `/${prefix}/`;
    return joinBaseAndPath(normalizePublicPath(base), `/admin/workflow/${segment}/${encodedId}`);
  }
  const configuredPublicPath = win?.__nocobase_public_path__;
  const base = stripModernPrefix(configuredPublicPath || app?.getPublicPath?.() || '/');
  return joinBaseAndPath(base, `/admin/settings/workflow/${segment}/${encodedId}`);
}

export function resolveWorkflowCanvasHref(workflowId: number | string, app?: TestManagerRouteAppLike | null): string {
  return resolveWorkflowHref('workflow', workflowId, app);
}

export function resolveWorkflowExecutionHref(
  executionId: number | string,
  app?: TestManagerRouteAppLike | null,
): string {
  return resolveWorkflowHref('execution', executionId, app);
}

export const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
export const PG_SCHEMA_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export function isReservedSchema(name: string): boolean {
  return RESERVED_PG_SCHEMAS.has(name) || name.startsWith('pg_');
}

export function hasRunnerConnector(tenant: Partial<TestTenantRecord>): boolean {
  return Boolean(tenant.executionWorkflowKey || tenant.runnerWebhookUrl || tenant.playwrightStackId);
}

export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${Math.round(sec * 10) / 10}s`;
  return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

export interface RunnerWorkflowMetaItem {
  id: number;
  key: string;
  title: string;
  enabled: boolean;
}

export interface IntegrationsMetaPayload {
  gitRepos: Array<{ id: number; name: string; defaultBranch: string }>;
  portainerPipelines: Array<{ id: number; name: string; branch: string }>;
  runnerWorkflows: RunnerWorkflowMetaItem[];
}

export const EMPTY_INTEGRATIONS: IntegrationsMetaPayload = {
  gitRepos: [],
  portainerPipelines: [],
  runnerWorkflows: [],
};

export function testSettingsHref(
  tab: 'workbench' | 'ci-runs' | 'suites',
  params: { tenantId?: number; testRunId?: number; gateRunId?: number; pipelineId?: number },
  app?: TestManagerRouteAppLike | null,
): string {
  const base =
    app?.router?.getBasename?.() || app?.getPublicPath?.() || getRuntimeWindow()?.__nocobase_public_path__ || '/';
  const url = joinBaseAndPath(normalizePublicPath(base), `/admin/settings/test-manager/${tab}`);
  const query = new URLSearchParams();
  for (const [name, id] of Object.entries(params)) {
    if (id) query.set(name, String(id));
  }
  return query.size ? `${url}?${query}` : url;
}
