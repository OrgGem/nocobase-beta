// SPDX-License-Identifier: Apache-2.0

/**
 * Shared action utilities
 */

import type { Context } from '@nocobase/actions';
import type { FolderContext, ODataQuery } from '../services/types';

/**
 * Normalize and apply error status + body from a caught exception.
 * Prioritises an explicit `statusCode` property (set by UiPathApiClient),
 * then falls back to HTTP-level inference from the message.
 */
export function handleError(ctx: Context, error: any) {
  const message = error?.message || 'Unknown error';
  const statusCode = Number(error?.statusCode);
  ctx.status = Number.isFinite(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 400;
  ctx.body = { errors: [{ message }] };
}

/**
 * Extract folder context from action params.
 * Client sends folderId/folderKey/folderPath as top-level params.
 */
export function extractFolderContext(params: any): FolderContext | undefined {
  const { folderId, folderKey, folderPath } = params;
  const hasFolderOverride =
    Object.prototype.hasOwnProperty.call(params, 'folderId') ||
    Object.prototype.hasOwnProperty.call(params, 'folderKey') ||
    Object.prototype.hasOwnProperty.call(params, 'folderPath');

  if (!hasFolderOverride) {
    return undefined;
  }

  return {
    folderId: folderId === undefined || folderId === null || folderId === '' ? undefined : Number(folderId),
    folderKey: folderKey || undefined,
    folderPath: folderPath || undefined,
  };
}

/**
 * Extract OData-compatible filter from action params.
 */
export function extractODataFilter(params: Record<string, unknown>): ODataQuery & { $top: number } {
  const query: ODataQuery & { $top: number } = { $top: Number(params.top) || 50 };
  // Direct callers may still pass a string filter. NocoBase collection filters are objects.
  const filter = params.odataFilter ?? params.filter;
  if (params.skip) query.$skip = Number(params.skip);
  if (typeof filter === 'string' && filter) query.$filter = filter;
  if (typeof params.select === 'string' && params.select) query.$select = params.select;
  if (typeof params.expand === 'string' && params.expand) query.$expand = params.expand;
  if (typeof params.orderby === 'string' && params.orderby) query.$orderby = params.orderby;
  if (params.count !== undefined) query.$count = params.count === 'true' || params.count === true;

  return query;
}
