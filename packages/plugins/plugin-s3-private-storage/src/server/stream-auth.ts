/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { resolvePrivateS3ApiPrefix } from './storages/get-file-url';

type StreamAuthContext = {
  state: {
    currentUser?: unknown;
  };
  throw(status: number, message: string): void;
};

type StreamMiddlewareContext = {
  method?: string;
  path?: string;
  state?: Record<string, unknown>;
};

export function assertStreamAuthenticated(ctx: StreamAuthContext) {
  if (!ctx.state.currentUser) {
    ctx.throw(401, 'Unauthenticated');
    return false;
  }

  return true;
}

export function isPrivateStreamRequestPath(
  pathname: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!pathname) {
    return false;
  }
  const normalizedPath = pathname.replace(/\/+$/g, '') || '/';
  const configuredPrefix = resolvePrivateS3ApiPrefix(env);
  return normalizedPath === `${configuredPrefix}/attachments:stream` || normalizedPath === '/api/attachments:stream';
}

/**
 * Marks GET/HEAD requests to `/api/attachments:stream` as browser file-access
 * requests so NocoBase's `getBearerToken` middleware can fall back to the
 * HttpOnly `authToken` session cookie when browsers follow `302` redirects from
 * `/files/<app>/<dataSource>/<collection>/<id>` (thumbnails, `<a download>`,
 * `saveAs`, `triggerFileDownload`) without `Authorization` headers.
 */
export function createPrivateStreamFileAccessMiddleware(env: Record<string, string | undefined> = process.env) {
  return async function s3PrivateStreamFileAccess(ctx: StreamMiddlewareContext, next: () => Promise<unknown>) {
    const method = (ctx.method || '').toUpperCase();
    if ((method !== 'GET' && method !== 'HEAD') || !isPrivateStreamRequestPath(ctx.path || '', env)) {
      return next();
    }

    ctx.state = ctx.state || {};
    const previousFileAccess = ctx.state.fileAccess;
    ctx.state.fileAccess = previousFileAccess || { stream: true };
    try {
      return await next();
    } finally {
      if (previousFileAccess === undefined) {
        delete ctx.state.fileAccess;
      } else {
        ctx.state.fileAccess = previousFileAccess;
      }
    }
  };
}
