/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

type FileRecordLike = {
  id?: string | number;
  collectionName?: string;
  collection?: string;
  constructor?: {
    name?: string;
    collection?: {
      name?: string;
    };
  };
};

export type PrivateS3StreamUrlOptions = {
  download?: boolean;
};

function normalizePathPrefix(rawPrefix?: string): string {
  if (!rawPrefix || !rawPrefix.trim()) {
    return '';
  }
  const trimmed = rawPrefix.trim().replace(/\/+$/g, '');
  if (!trimmed || trimmed === '/') {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function resolvePrivateS3ApiPrefix(env: Record<string, string | undefined> = process.env): string {
  const publicPath = normalizePathPrefix(env.APP_PUBLIC_PATH);
  const apiBasePath = normalizePathPrefix(env.API_BASE_PATH) || '/api';
  if (publicPath && !apiBasePath.startsWith(`${publicPath}/`) && apiBasePath !== publicPath) {
    return `${publicPath}${apiBasePath}`;
  }
  return apiBasePath;
}

export function getPrivateS3StreamCollectionName(file: FileRecordLike) {
  if (typeof file.collectionName === 'string' && file.collectionName.trim()) {
    return file.collectionName.trim();
  }
  if (typeof file.collection === 'string' && file.collection.trim()) {
    return file.collection.trim();
  }
  return file.constructor?.name === 'aiFiles' ? 'aiFiles' : file.constructor?.collection?.name || 'attachments';
}

export function getPrivateS3StreamUrl(file: FileRecordLike, preview?: boolean, options?: PrivateS3StreamUrlOptions) {
  const fileId = file.id;
  if (fileId === undefined || fileId === null || fileId === '') {
    return '';
  }
  const collectionName = getPrivateS3StreamCollectionName(file);
  const mode = options?.download ? 'attachment' : preview ? 'inline' : 'attachment';
  const apiPrefix = resolvePrivateS3ApiPrefix();
  return `${apiPrefix}/attachments:stream?filterByTk=${encodeURIComponent(
    String(fileId),
  )}&mode=${mode}&collection=${encodeURIComponent(collectionName)}`;
}
