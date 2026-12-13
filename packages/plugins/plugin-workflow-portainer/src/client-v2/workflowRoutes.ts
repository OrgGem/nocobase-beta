/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type WorkflowRouteAppLike = {
  getPublicPath?: () => string;
  router?: {
    getBasename?: () => string | undefined;
  };
};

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

function isModernWorkflowRuntime(app?: WorkflowRouteAppLike | null): boolean {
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
  app?: WorkflowRouteAppLike | null,
): string {
  const encodedId = encodeURIComponent(String(id));
  const segment = type === 'workflow' ? 'workflows' : 'executions';
  const win = getRuntimeWindow();
  if (isModernWorkflowRuntime(app)) {
    const prefix = getInjectedModernPrefix() || 'v';
    const rawBasename = app?.router?.getBasename?.()?.trim();
    const normalizedBasename = rawBasename ? normalizePublicPath(rawBasename) : '';
    const hasModernBasename =
      Boolean(normalizedBasename) &&
      normalizedBasename !== '/' &&
      (normalizedBasename.includes(`/${prefix}/`) || normalizedBasename === `/${prefix}/`);
    const base = hasModernBasename
      ? normalizedBasename
      : app?.getPublicPath?.() || win?.__nocobase_public_path__ || `/${prefix}/`;
    return joinBaseAndPath(normalizePublicPath(base), `/admin/workflow/${segment}/${encodedId}`);
  }
  const configuredPublicPath = win?.__nocobase_public_path__;
  const rawBasename = app?.router?.getBasename?.()?.trim();
  const nonRootBasename = rawBasename && normalizePublicPath(rawBasename) !== '/' ? rawBasename : '';
  const base = stripModernPrefix(nonRootBasename || configuredPublicPath || app?.getPublicPath?.() || '/');
  return joinBaseAndPath(base, `/admin/settings/workflow/${segment}/${encodedId}`);
}

export function resolveWorkflowExecutionHref(executionId: number | string, app?: WorkflowRouteAppLike | null): string {
  return resolveWorkflowHref('execution', executionId, app);
}
