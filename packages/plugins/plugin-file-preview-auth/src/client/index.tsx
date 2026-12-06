// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DownloadOutlined,
  LeftOutlined,
  RightOutlined,
  CopyOutlined,
  SyncOutlined,
  ClockCircleOutlined,
  CheckCircleOutlined,
  ScanOutlined,
  ThunderboltOutlined,
  EyeOutlined,
} from '@ant-design/icons';
import { Modal, Button, Spin, Alert, Space, message, Tabs, Tag } from 'antd';
import { Plugin, useAPIClient, attachmentFileTypes, matchMimetype, useComponent } from '@nocobase/client';
// @ts-ignore
import { filePreviewTypes } from '@nocobase/plugin-file-manager';
import { filePreviewTypes as filePreviewTypesV2 } from '@nocobase/plugin-file-manager/client-v2';
import { useT } from './locale';
import { AIFilePreviewAction, registerFilePreviewAIWorkContext } from './AIFilePreviewAction';
import { DocumentPreviewController } from '../shared/DocumentPreviewModal';
import {
  buildAuthSessionCacheKey,
  buildDocumentRequestHeaders,
  parseContentDispositionFilename,
  resolveApiActionUrl,
  type DocumentPreviewApiClientLike,
  type DocumentPreviewHandle,
  type DocumentPreviewSource,
} from '../shared/documentPreview';
import {
  combineTitleAndExt,
  createLruBlobCache,
  ensurePreviewModalStyles,
  getPreviewModalWidth,
  isInternalAuthenticatedDownloadUrl,
  normalizeMimeTypeValue,
  parseAttachmentStreamUrl,
  parseExtStorageDownloadUrl,
  parsePermanentFileUrl,
  parseXlsxSheetsToRows,
  PREVIEW_MODAL_CLASS,
  PREVIEW_MODAL_STYLE,
  PREVIEW_MODAL_WRAP_CLASS,
  toPdfBlob,
} from '../shared/previewHelpers';

export type { DocumentPreviewHandle, DocumentPreviewSource };

// ─── Supported MIME types ────────────────────────────────────────────

const PDF_MIME_TYPES = ['application/pdf'];
const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'image/bmp',
  'image/avif',
];
const TEXT_MIME_TYPES = [
  'text/plain',
  'text/csv',
  'text/html',
  'text/css',
  'text/javascript',
  'application/json',
  'application/xml',
  'text/xml',
  'text/yaml',
  'application/x-yaml',
];
const DOCX_MIME_TYPES = ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
const XLSX_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
];

const PDF_EXTS = ['pdf'];
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'];
const TEXT_EXTS = ['txt', 'csv', 'html', 'css', 'js', 'json', 'xml', 'log', 'md', 'yaml', 'yml', 'xaml'];
const DOCX_EXTS = ['docx'];
const XLSX_EXTS = ['xlsx', 'xls'];
const PPTX_MIME_TYPES = ['application/vnd.openxmlformats-officedocument.presentationml.presentation'];
const PPTX_EXTS = ['pptx'];
const IMAGE_PLACEHOLDER_ICON_MAP: Record<string, string> = {
  png: 'png-200-200.png',
  jpg: 'jpeg-200-200.png',
  jpeg: 'jpeg-200-200.png',
  gif: 'gif-200-200.png',
  webp: 'png-200-200.png',
  bmp: 'png-200-200.png',
  svg: 'svg-200-200.png',
  avif: 'png-200-200.png',
};
const MIME_IMAGE_PLACEHOLDER_ICON_MAP: Record<string, string> = {
  'image/png': IMAGE_PLACEHOLDER_ICON_MAP.png,
  'image/jpeg': IMAGE_PLACEHOLDER_ICON_MAP.jpeg,
  'image/jpg': IMAGE_PLACEHOLDER_ICON_MAP.jpeg,
  'image/gif': IMAGE_PLACEHOLDER_ICON_MAP.gif,
  'image/webp': IMAGE_PLACEHOLDER_ICON_MAP.webp,
  'image/bmp': IMAGE_PLACEHOLDER_ICON_MAP.bmp,
  'image/svg+xml': IMAGE_PLACEHOLDER_ICON_MAP.svg,
  'image/avif': IMAGE_PLACEHOLDER_ICON_MAP.avif,
};

// ─── Utility functions ──────────────────────────────────────────────

function isBlobInstance(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

function getPreviewFileRecord(file: any) {
  if (!file || typeof file === 'string' || isBlobInstance(file)) {
    return file;
  }

  const response = file.response;
  if (!response || typeof response !== 'object') {
    return file;
  }

  return {
    ...response,
    ...file,
    id: file.id ?? response.id,
    uid: file.uid ?? response.uid,
    url: file.url ?? response.url,
    downloadUrl: file.downloadUrl ?? response.downloadUrl,
    preview: file.preview || response.preview,
    filename: file.filename ?? response.filename,
    name: file.name ?? response.name,
    title: file.title ?? response.title,
    extname: file.extname ?? response.extname,
    mimetype: file.mimetype ?? response.mimetype,
    size: file.size ?? response.size,
    path: file.path ?? response.path,
    directoryId: file.directoryId ?? response.directoryId,
    storageId: file.storageId ?? response.storageId,
    storageType: file.storageType ?? response.storageType ?? file.storage?.type ?? response.storage?.type,
    storageName: file.storageName ?? response.storageName ?? file.storage?.name ?? response.storage?.name,
    storage: file.storage ?? response.storage,
    collectionName: file.collectionName ?? response.collectionName,
    lastModified: file.lastModified ?? response.lastModified,
  };
}

function getOriginBlob(file: unknown): Blob | null {
  if (isBlobInstance(file)) {
    return file;
  }
  const record = getPreviewFileRecord(file);
  if (isObjectRecord(record)) {
    if (isBlobInstance(record.originFileObj)) {
      return record.originFileObj;
    }
    if (isBlobInstance(record.blob)) {
      return record.blob;
    }
  }
  return null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function normalizeOcrAttachmentId(value: unknown): string | number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) ? trimmed : null;
  }

  return null;
}

function mergeFileCollectionContext(
  file: unknown,
  fileCollection?: { dataSourceKey?: string; collectionName?: string },
): unknown {
  const collectionName = fileCollection?.collectionName?.trim();
  if (!collectionName) {
    return file;
  }
  if (typeof file === 'string') {
    return {
      url: file,
      collectionName,
      ...(fileCollection?.dataSourceKey ? { dataSourceKey: fileCollection.dataSourceKey } : {}),
    };
  }
  if (!isObjectRecord(file) || isBlobInstance(file)) {
    return file;
  }
  if (file.collectionName || file.collection) {
    return file;
  }
  return {
    ...file,
    collectionName,
    ...(fileCollection?.dataSourceKey && !file.dataSourceKey ? { dataSourceKey: fileCollection.dataSourceKey } : {}),
  };
}

export function getOcrAttachmentId(file: unknown): string | number | null {
  const inputRecord = isObjectRecord(file) ? file : typeof file === 'string' ? { url: file } : {};
  const responseRecord = isObjectRecord(inputRecord.response) ? inputRecord.response : {};
  const previewRecord = getPreviewFileRecord(file);
  const normalizedPreviewRecord = isObjectRecord(previewRecord) ? previewRecord : {};
  const candidateUrl =
    normalizedPreviewRecord.url ??
    normalizedPreviewRecord.preview ??
    normalizedPreviewRecord.downloadUrl ??
    inputRecord.url;
  const permanentTarget = parsePermanentFileUrl(candidateUrl);
  const streamTarget = parseAttachmentStreamUrl(candidateUrl);
  const candidates = [
    normalizedPreviewRecord.attachmentId,
    normalizedPreviewRecord.id,
    responseRecord.attachmentId,
    responseRecord.id,
    inputRecord.attachmentId,
    inputRecord.id,
    normalizedPreviewRecord.uid,
    responseRecord.uid,
    inputRecord.uid,
    permanentTarget?.id,
    streamTarget?.id,
  ];

  for (const candidate of candidates) {
    const attachmentId = normalizeOcrAttachmentId(candidate);
    if (attachmentId != null) {
      return attachmentId;
    }
  }

  return null;
}

// Server-side OCR (runOcr/getOcrStatus) only queries the `attachments` collection, so files from other collections (e.g. aiFiles or custom file collections) must skip OCR to avoid 404s from filePreviewAuth:getOcrStatus.
export function isOcrCapableCollection(file: unknown, apiBaseUrl?: string): boolean {
  const inputRecord = isObjectRecord(file) ? file : typeof file === 'string' ? { url: file } : {};
  const previewRecord = getPreviewFileRecord(file);
  const normalizedPreviewRecord = isObjectRecord(previewRecord) ? previewRecord : {};
  const candidateUrl =
    normalizedPreviewRecord.url ??
    normalizedPreviewRecord.downloadUrl ??
    normalizedPreviewRecord.preview ??
    inputRecord.url;
  if (
    normalizedPreviewRecord.directoryId != null ||
    inputRecord.directoryId != null ||
    parseExtStorageDownloadUrl(candidateUrl, apiBaseUrl)
  ) {
    return false;
  }
  const permanentTarget = parsePermanentFileUrl(candidateUrl);
  const streamTarget = parseAttachmentStreamUrl(candidateUrl, apiBaseUrl);
  const collectionName =
    normalizedPreviewRecord.collectionName ??
    inputRecord.collectionName ??
    inputRecord.collection ??
    permanentTarget?.collectionName ??
    streamTarget?.collectionName;
  return collectionName == null || collectionName === '' || collectionName === 'attachments';
}

const getFileExt = (file: any): string => {
  const record = getPreviewFileRecord(file);
  const value =
    typeof record === 'string'
      ? record
      : record?.extname || record?.name || record?.filename || record?.url || record?.path || '';
  const clean = String(value).split('?')[0].split('#')[0];
  const index = clean.lastIndexOf('.');
  return index !== -1
    ? clean
        .slice(index + 1)
        .toLowerCase()
        .replace(/^\./, '')
    : '';
};

const getNormalizedMimeType = (file: unknown): string => {
  const blob = getOriginBlob(file);
  if (blob?.type) {
    const normalizedBlobMime = normalizeMimeTypeValue(blob.type);
    if (normalizedBlobMime) {
      return normalizedBlobMime;
    }
  }
  const record = getPreviewFileRecord(file);
  if (!isObjectRecord(record)) {
    return '';
  }
  return normalizeMimeTypeValue(record.mimetype) || normalizeMimeTypeValue(record.type);
};

const resolveFileUrl = (file: any): string => {
  const record = getPreviewFileRecord(file);
  const url =
    typeof record === 'string' ? record : record?.url || record?.preview || record?.downloadUrl || record?.path;
  if (!url || typeof url !== 'string') {
    return '';
  }
  if (/^(blob|data|https?):/i.test(url)) {
    return url;
  }
  const origin = typeof location !== 'undefined' ? location.origin : 'http://local';
  return `${origin}/${url.replace(/^\//, '')}`;
};

const hasPreviewSource = (file: unknown): boolean => {
  if (getOriginBlob(file) || resolveFileUrl(file)) {
    return true;
  }
  const record = getPreviewFileRecord(file);
  return Boolean(isObjectRecord(record) && (record.id != null || record.uid != null));
};

const getFileDependencyKey = (file: any): string => {
  const blob = getOriginBlob(file);
  if (blob) {
    const fileName = typeof File !== 'undefined' && blob instanceof File ? blob.name : '';
    return `blob:${fileName}:${blob.size}:${blob.type}`;
  }
  if (typeof file === 'string') return file;
  const record = getPreviewFileRecord(file);
  if (!record) return '';
  return [
    record.id,
    record.uid,
    record.directoryId,
    record.url,
    record.downloadUrl,
    record.preview,
    record.path,
    record.storageId,
    record.storageType,
    record.storageName,
    record.collectionName,
    record.lastModified,
    record.size,
  ]
    .filter((value) => value != null && value !== '')
    .join(':');
};

const isPdfFile = (file: any): boolean => {
  const mime = getNormalizedMimeType(file);
  if (mime && PDF_MIME_TYPES.includes(mime)) return true;
  const ext = getFileExt(file);
  return !!ext && PDF_EXTS.includes(ext);
};

const isImageFile = (file: any): boolean => {
  const record = getPreviewFileRecord(file);
  const mime = getNormalizedMimeType(file);
  if (mime && IMAGE_MIME_TYPES.includes(mime)) return true;
  if (mime && isObjectRecord(record) && matchMimetype({ ...record, mimetype: mime }, 'image/*')) return true;
  const ext = getFileExt(file);
  return !!ext && IMAGE_EXTS.includes(ext);
};

const isTextFile = (file: any): boolean => {
  const mime = getNormalizedMimeType(file);
  if (mime && TEXT_MIME_TYPES.includes(mime)) return true;
  const ext = getFileExt(file);
  return !!ext && TEXT_EXTS.includes(ext);
};

const isDocxFile = (file: any): boolean => {
  const mime = getNormalizedMimeType(file);
  if (mime && DOCX_MIME_TYPES.includes(mime)) return true;
  const ext = getFileExt(file);
  return !!ext && DOCX_EXTS.includes(ext);
};

const isXlsxFile = (file: any): boolean => {
  const mime = getNormalizedMimeType(file);
  if (mime && XLSX_MIME_TYPES.includes(mime)) return true;
  const ext = getFileExt(file);
  return !!ext && XLSX_EXTS.includes(ext);
};

const isPptxFile = (file: any): boolean => {
  const mime = getNormalizedMimeType(file);
  if (mime && PPTX_MIME_TYPES.includes(mime)) return true;
  const ext = getFileExt(file);
  return !!ext && PPTX_EXTS.includes(ext);
};

const isPreviewableFile = (file: any): boolean => {
  return (
    isPdfFile(file) || isImageFile(file) || isTextFile(file) || isDocxFile(file) || isXlsxFile(file) || isPptxFile(file)
  );
};

export function isOcrCompleteStatus(status?: string): boolean {
  return ['waiting-verify', 'success', 'verified', 'accepted', 'rejected'].includes(status || '');
}

type OcrStatusRecord = {
  id?: string | number | null;
  attachmentId?: string | number | null;
  status?: string;
  error?: string | null;
};

function isOcrStatusRecord(value: unknown): value is OcrStatusRecord {
  if (!isObjectRecord(value)) return false;
  return (
    typeof value.status === 'string' ||
    normalizeOcrAttachmentId(value.attachmentId) != null ||
    normalizeOcrAttachmentId(value.id) != null
  );
}

export function extractOcrStatusRecord(response: unknown): OcrStatusRecord | null {
  let current = response;
  for (let depth = 0; depth < 5; depth += 1) {
    if (isOcrStatusRecord(current)) {
      return current;
    }
    if (!isObjectRecord(current)) {
      return null;
    }
    current = current.data;
  }
  return null;
}

export const getFileDisplayName = (file: unknown): string => {
  if (typeof File !== 'undefined' && file instanceof File && file.name) {
    return file.name;
  }
  const record = getPreviewFileRecord(file);
  if (!isObjectRecord(record)) return 'download';
  if (record.title && record.extname) {
    const combined = combineTitleAndExt(record.title, record.extname);
    if (combined) return combined;
  }
  return String(record.filename || record.name || record.title || 'download');
};

const loadedBlobCache = createLruBlobCache(20);
const serverFilenameCache = new Map<string, string>();

function getBlobCacheKey(file: any, downloadUrl: string): string {
  return `${getFileDependencyKey(file) || downloadUrl}`;
}

function normalizeFileForServer(file: any, apiBaseUrl?: string) {
  const record = getPreviewFileRecord(typeof file === 'string' ? { url: file } : file);
  const candidateUrl = record?.url ?? record?.downloadUrl ?? record?.preview;
  const extStorageTarget = parseExtStorageDownloadUrl(candidateUrl, apiBaseUrl);
  const permanentTarget = parsePermanentFileUrl(candidateUrl);
  const streamTarget = parseAttachmentStreamUrl(candidateUrl, apiBaseUrl);
  const mimetype = getNormalizedMimeType(file) || undefined;
  return {
    id: record?.id ?? permanentTarget?.id ?? streamTarget?.id,
    uid: record?.uid,
    url: record?.url,
    preview: record?.preview,
    filename: record?.filename || record?.name,
    name: record?.name || record?.filename,
    title: record?.title,
    extname: record?.extname ?? (permanentTarget?.extname ? `.${permanentTarget.extname}` : undefined),
    mimetype,
    size: record?.size,
    path: record?.path ?? extStorageTarget?.path,
    directoryId: record?.directoryId ?? extStorageTarget?.directoryId,
    storageId: record?.storageId ?? record?.storage_id ?? record?.storage?.id,
    storage_id: record?.storage_id,
    storageType: record?.storageType || record?.storage?.type,
    storageName: record?.storageName || record?.storage?.name,
    storage: record?.storage,
    collectionName:
      record?.collectionName ?? record?.collection ?? permanentTarget?.collectionName ?? streamTarget?.collectionName,
    lastModified: record?.lastModified,
  };
}

function getPublicAssetUrl(path: string): string {
  const publicPath =
    typeof window === 'undefined'
      ? '/'
      : window['__nocobase_dev_public_path__'] || window['__nocobase_public_path__'] || '/';
  return `${publicPath.replace(/\/?$/, '/')}${path.replace(/^\//, '')}`;
}

function getImageThumbnailPlaceholderUrl(file: any): string {
  const record = getPreviewFileRecord(file);
  const ext = getFileExt(record);
  const mimetype = getNormalizedMimeType(record);
  const icon = IMAGE_PLACEHOLDER_ICON_MAP[ext] || MIME_IMAGE_PLACEHOLDER_ICON_MAP[mimetype] || 'unknown-200-200.png';
  return getPublicAssetUrl(`file-placeholder/${icon}`);
}

function getSafeImageThumbnailUrl(file: any, apiBaseUrl?: string): string {
  const record = getPreviewFileRecord(file);
  const thumbnailUrl = [record?.preview, record?.url].find((url) => typeof url === 'string' && url);
  if (thumbnailUrl && !isInternalAuthenticatedDownloadUrl(thumbnailUrl, apiBaseUrl)) {
    return thumbnailUrl;
  }
  return getImageThumbnailPlaceholderUrl(record);
}

function isS3PrivateFile(file: any): boolean {
  const normalized = normalizeFileForServer(typeof file === 'string' ? { url: file } : file || {});
  const storageType = normalized.storageType || normalized.storage?.type;
  return storageType === 's3-private' || storageType === 'aws-s3-private';
}

function isAttachmentStreamCandidate(file: any, sourceUrl: string): boolean {
  const normalized = normalizeFileForServer(typeof file === 'string' ? { url: file } : file || {});
  const collection = normalized.collectionName || 'attachments';
  const id = normalized.id || normalized.uid;
  if (id == null) {
    return false;
  }

  if (isS3PrivateFile(file)) {
    return true;
  }

  return collection === 'attachments' && !sourceUrl;
}

function buildAttachmentStreamUrl(
  file: any,
  mode: 'inline' | 'attachment',
  apiClient?: DocumentPreviewApiClientLike,
): string {
  const normalized = normalizeFileForServer(typeof file === 'string' ? { url: file } : file || {});
  const id = normalized.id || normalized.uid;
  if (id == null) {
    return '';
  }

  const params = new URLSearchParams({
    filterByTk: String(id),
    mode,
    collection: normalized.collectionName || 'attachments',
  });
  return resolveApiActionUrl(apiClient, `attachments:stream?${params.toString()}`);
}

export function buildAuthenticatedDownloadUrl(
  file: any,
  mode: 'inline' | 'attachment' = 'inline',
  apiClient?: DocumentPreviewApiClientLike,
): string {
  const apiBaseUrl = apiClient?.axios?.defaults?.baseURL;
  const normalized = normalizeFileForServer(typeof file === 'string' ? { url: file } : file || {}, apiBaseUrl);
  const sourceUrl = resolveFileUrl(file);
  if (sourceUrl && (/^(blob|data):/i.test(sourceUrl) || isInternalAuthenticatedDownloadUrl(sourceUrl, apiBaseUrl))) {
    return sourceUrl;
  }

  if (isAttachmentStreamCandidate(file, sourceUrl)) {
    return buildAttachmentStreamUrl(file, mode, apiClient);
  }

  const id = normalized.id || normalized.uid;
  if (id != null) {
    const collection = normalized.collectionName || 'attachments';
    const params = new URLSearchParams();
    params.set('mode', mode);
    params.set('id', String(id));
    params.set('collection', collection);
    if (sourceUrl) {
      params.set('url', sourceUrl);
    }
    const storageId = normalized.storageId || normalized.storage_id || normalized.storage?.id;
    if (storageId != null && storageId !== '') {
      params.set('storageId', String(storageId));
    }
    if (normalized.filename || normalized.name) {
      params.set('filename', String(normalized.filename || normalized.name));
    }
    if (normalized.mimetype) {
      params.set('mimetype', normalized.mimetype);
    }
    return resolveApiActionUrl(apiClient, `filePreviewAuth:download?${params.toString()}`);
  }

  return sourceUrl || '';
}

type AuthContextInput = DocumentPreviewApiClientLike | string | undefined;

function normalizeAuthContext(input: AuthContextInput): {
  apiClient: DocumentPreviewApiClientLike | undefined;
  explicitToken: string | undefined;
} {
  if (typeof input === 'string') {
    return { apiClient: undefined, explicitToken: input };
  }
  return { apiClient: input, explicitToken: undefined };
}

// ─── fetchFileAsBlob: fetch with full NocoBase auth & role headers ──

async function fetchFileAsBlob(url: string, authInput: AuthContextInput, cacheKey?: string): Promise<Blob> {
  if (/^(blob|data):/i.test(url)) {
    const localResponse = await fetch(url);
    if (!localResponse.ok) {
      throw new Error(`Failed to fetch file: ${localResponse.status} ${localResponse.statusText}`);
    }
    return localResponse.blob();
  }

  const { apiClient, explicitToken } = normalizeAuthContext(authInput);
  const { headers } = buildDocumentRequestHeaders(apiClient);
  if (explicitToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${explicitToken}`);
  }

  const response = await fetch(url, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
  }
  const dispositionFilename = parseContentDispositionFilename(response.headers?.get?.('content-disposition'));
  if (dispositionFilename && cacheKey) {
    serverFilenameCache.set(cacheKey, dispositionFilename);
  }
  return response.blob();
}

export async function getLoadedFileBlob(
  file: unknown,
  authInput: AuthContextInput,
  mode: 'inline' | 'attachment' = 'inline',
): Promise<Blob> {
  const directBlob = getOriginBlob(file);
  if (directBlob) {
    return directBlob;
  }

  const { apiClient, explicitToken } = normalizeAuthContext(authInput);
  const downloadUrl = buildAuthenticatedDownloadUrl(file, mode === 'attachment' ? 'inline' : mode, apiClient);
  if (!downloadUrl || downloadUrl.endsWith('?')) {
    throw new Error('No file URL');
  }
  const sessionKey = buildAuthSessionCacheKey(apiClient, explicitToken);
  const cacheKey = getBlobCacheKey(file, downloadUrl);
  return loadedBlobCache.getOrLoad(sessionKey, cacheKey, () => fetchFileAsBlob(downloadUrl, authInput, cacheKey));
}

// ─── Authenticated download helper ─────────────────────────────────

async function downloadFileWithAuth(file: unknown, authInput: AuthContextInput): Promise<void> {
  const { apiClient } = normalizeAuthContext(authInput);
  const downloadUrl = buildAuthenticatedDownloadUrl(file, 'inline', apiClient);
  const cacheKey = getBlobCacheKey(file, downloadUrl);
  const blob = await getLoadedFileBlob(file, authInput, 'attachment');
  const displayName = getFileDisplayName(file);
  const serverName = serverFilenameCache.get(cacheKey);
  const fileName = displayName === 'download' && serverName ? serverName : displayName;
  const a = document.createElement('a');
  const objectUrl = URL.createObjectURL(blob);
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Small delay before revoking to ensure download starts
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

// ─── useBlobUrl hook ────────────────────────────────────────────────

function useBlobUrl(file: unknown, apiClient: DocumentPreviewApiClientLike, options?: { forcePdfMime?: boolean }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);
  const sessionKey = buildAuthSessionCacheKey(apiClient);
  const forcePdfMime = Boolean(options?.forcePdfMime);

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;
    if (!hasPreviewSource(currentFile)) {
      setLoading(false);
      setError('No file URL');
      return;
    }

    setLoading(true);
    setError(null);

    getLoadedFileBlob(currentFile, apiClient)
      .then((blob) => {
        if (cancelled) return;
        const safeBlob = forcePdfMime ? toPdfBlob(blob) : blob;
        const objectUrl = URL.createObjectURL(safeBlob);
        blobUrlRef.current = objectUrl;
        setBlobUrl(objectUrl);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [apiClient, fileDependencyKey, sessionKey, forcePdfMime]);

  return { blobUrl, loading, error };
}

// ─── useTextContent hook ────────────────────────────────────────────

function useTextContent(file: unknown, apiClient: DocumentPreviewApiClientLike) {
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);
  const sessionKey = buildAuthSessionCacheKey(apiClient);

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;
    if (!hasPreviewSource(currentFile)) {
      setLoading(false);
      setError('No file URL');
      return;
    }

    setLoading(true);
    setError(null);

    getLoadedFileBlob(currentFile, apiClient)
      .then((blob) => blob.text())
      .then((content) => {
        if (cancelled) return;
        setText(content);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, fileDependencyKey, sessionKey]);

  return { text, loading, error };
}

// ─── Loading / Error shared components ──────────────────────────────

function LoadingIndicator({ message: msg }: { message: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', width: '100%' }}>
      <Spin tip={msg} />
    </div>
  );
}

function ErrorMessage({ message: msg }: { message: string }) {
  return <div style={{ padding: 20, textAlign: 'center', color: '#ff4d4f' }}>{msg}</div>;
}

function PreviewModalTitle({
  file,
  title,
  ocrStatus,
  isOcrSupported,
}: {
  file: any;
  title: string;
  ocrStatus?: string;
  isOcrSupported?: boolean;
}) {
  const t = useT();
  const renderOcrTag = () => {
    if (!isOcrSupported || !ocrStatus) return null;
    switch (ocrStatus) {
      case 'pending-ocr':
        return (
          <Tag color="processing" icon={<SyncOutlined spin />}>
            {t('OCR Pending')}
          </Tag>
        );
      case 'waiting-verify':
      case 'success':
        return (
          <Tag color="warning" icon={<ClockCircleOutlined />}>
            {t('Waiting Verify')}
          </Tag>
        );
      case 'verified':
      case 'accepted':
        return (
          <Tag color="success" icon={<CheckCircleOutlined />}>
            {t('OCR Verified')}
          </Tag>
        );
      case 'rejected':
        return <Tag color="error">{t('OCR Rejected')}</Tag>;
      case 'failed':
        return <Tag color="error">{t('OCR Failed')}</Tag>;
      case 'no-ocr':
      default:
        return <Tag color="default">{t('No OCR')}</Tag>;
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingRight: 40 }}>
      <Space size={8} style={{ minWidth: 0, overflow: 'hidden' }}>
        <span
          style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}
          title={title}
        >
          {title}
        </span>
        {renderOcrTag()}
      </Space>
      <AIFilePreviewAction file={file} />
    </div>
  );
}

// ─── Inline Previewers (used inside modals) ─────────────────────────

function AuthPdfInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const { blobUrl, loading, error } = useBlobUrl(file, apiClient, { forcePdfMime: true });

  if (loading) return <LoadingIndicator message={t('Loading preview...')} />;
  if (error || !blobUrl) return <ErrorMessage message={t('Failed to load file preview')} />;
  return (
    <iframe src={blobUrl} title={getFileDisplayName(file)} width="100%" height="100%" style={{ border: 'none' }} />
  );
}

function AuthImageInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const { blobUrl, loading, error } = useBlobUrl(file, apiClient);

  if (loading) return <LoadingIndicator message={t('Loading preview...')} />;
  if (error || !blobUrl) return <ErrorMessage message={t('Failed to load file preview')} />;
  return (
    <img
      src={blobUrl}
      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
      alt={getFileDisplayName(file)}
    />
  );
}

function AuthTextInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const { text, loading, error } = useTextContent(file, apiClient);

  if (loading) return <LoadingIndicator message={t('Loading preview...')} />;
  if (error || text === null) return <ErrorMessage message={t('Failed to load file preview')} />;
  return (
    <pre
      style={{
        width: '100%',
        height: '100%',
        overflow: 'auto',
        padding: 16,
        margin: 0,
        fontSize: 13,
        lineHeight: 1.6,
        whiteSpace: 'pre-wrap',
        wordWrap: 'break-word',
        background: '#f5f5f5',
        border: 'none',
      }}
    >
      {text}
    </pre>
  );
}

function AuthDocxInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const sessionKey = buildAuthSessionCacheKey(apiClient);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;
    if (!hasPreviewSource(currentFile) || !containerRef.current) {
      setLoading(false);
      setError('No file URL');
      return;
    }

    setLoading(true);
    setError(null);

    const renderDocx = async () => {
      try {
        const blob = await getLoadedFileBlob(currentFile, apiClient);
        if (cancelled) return;
        // Dynamic import for code-splitting (bundled, no CDN needed)
        // @ts-ignore
        const docxPreview = await import('docx-preview');
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = '';
        await docxPreview.renderAsync(blob, containerRef.current, undefined, {
          className: 'docx-preview-wrapper',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: true,
          experimental: false,
          trimXmlDeclaration: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        });
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to render DOCX');
        setLoading(false);
      }
    };
    renderDocx();

    return () => {
      cancelled = true;
    };
  }, [apiClient, fileDependencyKey, sessionKey]);

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}>
      {loading && <LoadingIndicator message={t('Loading preview...')} />}
      {error && <ErrorMessage message={t('Failed to load file preview')} />}
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: '100%',
          overflow: 'auto',
          display: loading || error ? 'none' : 'block',
        }}
      />
    </div>
  );
}

function AuthXlsxInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const sessionKey = buildAuthSessionCacheKey(apiClient);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState<string>('');
  const [sheetsRows, setSheetsRows] = useState<Record<string, string[][]>>({});

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;
    if (!hasPreviewSource(currentFile)) {
      setLoading(false);
      setError('No file URL');
      return;
    }

    setLoading(true);
    setError(null);

    const loadWorkbook = async () => {
      try {
        const blob = await getLoadedFileBlob(currentFile, apiClient);
        if (cancelled) return;
        // @ts-ignore
        const XLSX = await import('xlsx');
        if (cancelled) return;
        const arrayBuffer = await blob.arrayBuffer();
        if (cancelled) return;
        const workbook = XLSX.read(arrayBuffer, { type: 'array' });
        const parsed = parseXlsxSheetsToRows(workbook, XLSX.utils);
        if (cancelled) return;
        setSheetNames(parsed.sheetNames);
        setActiveSheet(parsed.sheetNames[0] || '');
        setSheetsRows(parsed.sheetsRows);
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to render XLSX');
        setLoading(false);
      }
    };
    loadWorkbook();

    return () => {
      cancelled = true;
    };
  }, [apiClient, fileDependencyKey, sessionKey]);

  const activeRows = sheetsRows[activeSheet] || [];
  const columnCount = activeRows.reduce((max, row) => Math.max(max, row.length), 0);
  const headerRow = activeRows[0] || [];
  const bodyRows = activeRows.slice(1);

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {loading && <LoadingIndicator message={t('Loading preview...')} />}
      {error && <ErrorMessage message={t('Failed to load file preview')} />}
      {!loading && !error && (
        <>
          {sheetNames.length > 1 && (
            <div
              role="tablist"
              style={{
                display: 'flex',
                gap: 0,
                borderBottom: '1px solid #e8e8e8',
                background: '#fafafa',
                padding: '0 8px',
                flexShrink: 0,
                overflowX: 'auto',
              }}
            >
              {sheetNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={activeSheet === name}
                  onClick={() => setActiveSheet(name)}
                  style={{
                    padding: '8px 16px',
                    border: 'none',
                    borderBottom: activeSheet === name ? '2px solid #1890ff' : '2px solid transparent',
                    background: activeSheet === name ? '#fff' : 'transparent',
                    color: activeSheet === name ? '#1890ff' : '#666',
                    fontWeight: activeSheet === name ? 600 : 400,
                    cursor: 'pointer',
                    fontSize: 13,
                    whiteSpace: 'nowrap',
                    transition: 'all 0.2s',
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          <div ref={containerRef} style={{ flex: 1, overflow: 'auto', padding: 0 }}>
            {activeRows.length > 0 && columnCount > 0 ? (
              <table id="xlsx-preview-table">
                <thead>
                  <tr>
                    {Array.from({ length: columnCount }, (_, colIdx) => (
                      <th key={colIdx}>{headerRow[colIdx] ?? ''}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {bodyRows.map((row, rowIdx) => (
                    <tr key={rowIdx}>
                      {Array.from({ length: columnCount }, (_, colIdx) => (
                        <td key={colIdx}>{row[colIdx] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
          <style>{`
            #xlsx-preview-table {
              border-collapse: collapse;
              width: 100%;
              font-size: 13px;
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            #xlsx-preview-table td,
            #xlsx-preview-table th {
              border: 1px solid #e8e8e8;
              padding: 6px 10px;
              text-align: left;
              max-width: 320px;
              white-space: normal;
              word-break: break-word;
            }
            #xlsx-preview-table thead th {
              background: #fafafa;
              font-weight: 600;
              position: sticky;
              top: 0;
              z-index: 1;
            }
            #xlsx-preview-table tbody tr:nth-child(even) {
              background: #fafafa;
            }
            #xlsx-preview-table tbody tr:hover {
              background: #f0f7ff;
            }
          `}</style>
        </>
      )}
    </div>
  );
}

function AuthPptxInlinePreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const sessionKey = buildAuthSessionCacheKey(apiClient);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fileBlob, setFileBlob] = useState<Blob | null>(null);
  const [PptxPreviewer, setPptxPreviewer] = useState<React.ComponentType<{ file: Blob | null }> | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;
    if (!hasPreviewSource(currentFile)) {
      setLoading(false);
      setError('No file URL');
      return;
    }

    setLoading(true);
    setError(null);

    const renderPptx = async () => {
      try {
        const [blob, module] = await Promise.all([
          getLoadedFileBlob(currentFile, apiClient),
          // @ts-ignore
          import('react-pptx-preview-kit') as Promise<{ PptxPreview: React.ComponentType<{ file: Blob | null }> }>,
        ]);
        if (cancelled) return;
        setFileBlob(blob);
        setPptxPreviewer(() => module.PptxPreview);
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to render PPTX');
        setLoading(false);
      }
    };
    renderPptx();

    return () => {
      cancelled = true;
    };
  }, [apiClient, fileDependencyKey, sessionKey]);

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}>
      {loading && <LoadingIndicator message={t('Loading preview...')} />}
      {error && <ErrorMessage message={t('Failed to load file preview')} />}
      {!loading && !error && PptxPreviewer && (
        <div style={{ width: '100%', height: '100%', overflow: 'auto' }}>
          <PptxPreviewer file={fileBlob} />
        </div>
      )}
    </div>
  );
}

// ─── wrapWithAuthModalPreviewer ─────────────────────────────────────
// Custom wrapper that replaces the original wrapWithModalPreviewer.
// The key difference: it OVERRIDES the onDownload prop from parent
// components (DisplayPreviewFieldModel, UploadFieldModel) which use
// fetch(url) without auth — replacing it with our authenticated version.

const wrapWithAuthModalPreviewer = (Previewer: React.ComponentType<any>) => {
  return function AuthWrappedPreviewer(props: any) {
    const {
      open,
      onOpenChange,
      onClose,
      file: rawFile,
      fileCollection,
      index,
      list,
      onSwitchIndex,
      onDownload: _originalOnDownload,
    } = props;
    const file = useMemo(() => mergeFileCollectionContext(rawFile, fileCollection), [rawFile, fileCollection]);
    const apiClient = useAPIClient();
    const t = useT();
    const [previewMode, setPreviewMode] = useState<'visual' | 'raw'>('visual');

    useEffect(() => {
      if (open !== false) {
        ensurePreviewModalStyles();
      }
    }, [open]);

    // Override onDownload with authenticated version
    const authOnDownload = useCallback(
      async (fileOverride?: unknown) => {
        const target = fileOverride ? mergeFileCollectionContext(fileOverride, fileCollection) : file;
        if (!target) return;
        try {
          await downloadFileWithAuth(target, apiClient);
        } catch {
          message.error(t('Failed to download file'));
        }
      },
      [file, fileCollection, apiClient, t],
    );

    if (typeof open !== 'boolean') {
      return <Previewer {...props} file={file} onDownload={authOnDownload} />;
    }

    const title = getFileDisplayName(file);
    const canPreview = isPreviewableFile(file) || previewMode === 'raw';
    const hasListNav = Array.isArray(list) && list.length > 1 && typeof index === 'number' && Boolean(onSwitchIndex);
    const canPrev = hasListNav && index > 0;
    const canNext = hasListNav && index < list.length - 1;

    return (
      <Modal
        open={open}
        title={<PreviewModalTitle file={file} title={title} />}
        className={PREVIEW_MODAL_CLASS}
        wrapClassName={PREVIEW_MODAL_WRAP_CLASS}
        style={PREVIEW_MODAL_STYLE}
        onCancel={() => {
          onOpenChange?.(false);
          onClose?.();
          setPreviewMode('visual');
        }}
        footer={
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              justifyContent: 'space-between',
              alignItems: 'center',
              width: '100%',
            }}
          >
            <div key="left-actions">
              <Button onClick={() => setPreviewMode((prev) => (prev === 'visual' ? 'raw' : 'visual'))}>
                {previewMode === 'visual' ? t('View Raw Parsed Text') : t('View Visual Preview')}
              </Button>
            </div>
            <Space size={8} wrap>
              {hasListNav && (
                <>
                  <Button
                    icon={<LeftOutlined />}
                    disabled={!canPrev}
                    aria-label={t('Previous')}
                    onClick={() => canPrev && onSwitchIndex?.(index - 1)}
                  />
                  <Button
                    icon={<RightOutlined />}
                    disabled={!canNext}
                    aria-label={t('Next')}
                    onClick={() => canNext && onSwitchIndex?.(index + 1)}
                  />
                </>
              )}
              <Button icon={<DownloadOutlined />} aria-label={t('Download')} onClick={() => authOnDownload(file)}>
                {t('Download')}
              </Button>
            </Space>
          </div>
        }
        width={getPreviewModalWidth(canPreview)}
        centered={true}
      >
        <div
          style={{
            maxWidth: '100%',
            minWidth: 0,
            maxHeight: canPreview ? 'calc(100vh - 256px)' : 'auto',
            height: canPreview ? '80vh' : 'auto',
            width: '100%',
            background: 'white',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            overflow: 'auto',
          }}
        >
          {previewMode === 'raw' ? (
            <AuthRawTextPreviewer file={file} />
          ) : (
            <Previewer {...props} file={file} onDownload={authOnDownload} />
          )}
        </div>
      </Modal>
    );
  };
};

const EMPTY_PARSED_TEXT_SENTINEL =
  'The user is previewing this file, but no extractable text content was found by the server parser.';

export function extractCleanRawText(response: unknown): string {
  const outer = isObjectRecord(response) ? response : {};
  const data = isObjectRecord(outer.data) ? outer.data : outer;
  const payload = isObjectRecord(data.data) ? data.data : data;

  if (typeof payload.rawText === 'string') {
    return payload.rawText.trim();
  }

  const fallback = typeof payload.content === 'string' ? payload.content : '';
  const openEnd = fallback.indexOf('>');
  const closeStart = fallback.toLowerCase().lastIndexOf('</file_preview>');
  const inner =
    fallback.toLowerCase().startsWith('<file_preview') && openEnd !== -1 && closeStart > openEnd
      ? fallback.slice(openEnd + 1, closeStart).trim()
      : fallback.trim();

  if (inner === EMPTY_PARSED_TEXT_SENTINEL) {
    return '';
  }
  return inner.replace(/&lt;\/file_preview/gi, '</file_preview');
}

function AuthRawTextPreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const fileDependencyKey = getFileDependencyKey(file);
  const sessionKey = buildAuthSessionCacheKey(apiClient);

  // Use NocoBase's Markdown renderer if available (e.g. from plugin-field-markdown-vditor)
  const MarkdownVditor = useComponent('MarkdownVditor');
  const MarkdownVoid = useComponent('Markdown.Void');

  useEffect(() => {
    let cancelled = false;
    const currentFile = fileRef.current;

    const loadRawText = async () => {
      setLoading(true);
      setError(null);
      try {
        const apiBaseUrl = apiClient?.axios?.defaults?.baseURL;
        const normalized = normalizeFileForServer(currentFile, apiBaseUrl);
        const sourceUrl = resolveFileUrl(currentFile);
        const localBlob = getOriginBlob(currentFile);
        const isLocalOnly = Boolean(localBlob) || (Boolean(sourceUrl) && /^(blob|data):/i.test(sourceUrl));

        let response: unknown;
        if (isLocalOnly) {
          const blob = localBlob || (await getLoadedFileBlob(currentFile, apiClient));
          if (cancelled) return;
          const formData = new FormData();
          formData.append('file', blob, getFileDisplayName(currentFile));
          formData.append('attachment', JSON.stringify(normalized));
          response = await apiClient.request({
            url: 'filePreviewAuth:getContent',
            method: 'post',
            data: formData,
            headers: { 'Content-Type': 'multipart/form-data' },
          });
        } else {
          response = await apiClient.request({
            url: 'filePreviewAuth:getContent',
            method: 'post',
            data: { file: normalized },
          });
        }
        if (cancelled) return;
        setContent(extractCleanRawText(response));
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(err instanceof Error && err.message ? err.message : 'Failed to fetch raw text');
        setLoading(false);
      }
    };
    loadRawText();

    return () => {
      cancelled = true;
    };
  }, [fileDependencyKey, apiClient, sessionKey]);

  if (loading) return <Spin size="large" tip={t('Extracting raw text...')} style={{ marginTop: '40px' }} />;
  if (error) return <Alert type="error" message={error} style={{ width: '100%', margin: '20px' }} />;

  if (!content) {
    return (
      <Alert
        type="info"
        style={{ width: '100%', margin: '20px' }}
        description={t('No text content could be extracted from this file.')}
        showIcon
      />
    );
  }

  const handleCopy = () => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(content)
        .then(() => {
          message.success(t('Copied to clipboard'));
        })
        .catch((err) => {
          message.error(t('Failed to copy'));
          console.error('Copy error', err);
        });
    } else {
      // Fallback
      const textArea = document.createElement('textarea');
      textArea.value = content;
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand('copy');
        message.success(t('Copied to clipboard'));
      } catch {
        message.error(t('Failed to copy'));
      }
      document.body.removeChild(textArea);
    }
  };

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <Button
        size="small"
        icon={<CopyOutlined />}
        aria-label={t('Copy')}
        onClick={handleCopy}
        style={{
          position: 'absolute',
          top: '20px',
          right: '25px',
          zIndex: 10,
          background: 'rgba(255, 255, 255, 0.85)',
          color: '#1890ff',
          boxShadow: '0 2px 4px rgba(0,0,0,0.05)',
        }}
      >
        {t('Copy')}
      </Button>
      <div style={{ flex: 1, overflow: 'auto', padding: '20px', textAlign: 'left' }}>
        <style>
          {`
            .hide-vditor-toolbar .vditor-toolbar {
              display: none !important;
            }
            .hide-vditor-toolbar .vditor {
              border: none !important;
            }
          `}
        </style>
        <div className="hide-vditor-toolbar" style={{ height: '100%' }}>
          {MarkdownVditor ? (
            <MarkdownVditor value={content} disabled={true} />
          ) : MarkdownVoid ? (
            <MarkdownVoid content={content} />
          ) : (
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'monospace', fontSize: '13px' }}>
              {content}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Catch-all Modal Previewer (for attachmentFileTypes) ────────────
// Intercepts ALL file clicks in Upload/Attachment components and provides:
// - Authenticated preview for PDF/image/text
// - Authenticated download for ALL files (including non-previewable)

function AuthCatchAllModalPreviewer({ index, list, fileCollection, onSwitchIndex }: any) {
  const t = useT();
  const apiClient = useAPIClient();
  const rawFile = list[index];
  const file = useMemo(() => mergeFileCollectionContext(rawFile, fileCollection), [rawFile, fileCollection]);
  const [downloading, setDownloading] = useState(false);
  const [previewMode, setPreviewMode] = useState<'visual' | 'raw'>('visual');
  const [activeTab, setActiveTab] = useState<'preview' | 'ocr'>('preview');

  useEffect(() => {
    if (index != null) {
      ensurePreviewModalStyles();
    }
  }, [index]);

  // OCR state
  const [ocrStatus, setOcrStatus] = useState<string>('no-ocr');
  const [ocrResultId, setOcrResultId] = useState<string | number | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const ocrAttachmentId = useMemo(
    () => (isOcrCapableCollection(file, apiClient?.axios?.defaults?.baseURL) ? getOcrAttachmentId(file) : null),
    [apiClient, file],
  );

  const isOcrSupported = useMemo(() => {
    if (!file || !ocrAttachmentId) return false;
    return isPdfFile(file) || isImageFile(file);
  }, [file, ocrAttachmentId]);

  const OcrVerifyBlock = useComponent('OcrVerifyBlock');

  const applyOcrRecord = useCallback((record: OcrStatusRecord | null) => {
    if (!record) return;
    setOcrResultId(record.id || null);
    setOcrStatus(record.status || 'no-ocr');
    setOcrError(record.error || null);
  }, []);

  const loadOcrStatus = useCallback(
    async ({ updateState = true }: { updateState?: boolean } = {}) => {
      if (!ocrAttachmentId) return null;
      const res = await apiClient.request({
        url: 'filePreviewAuth:getOcrStatus',
        method: 'post',
        data: {
          attachmentId: ocrAttachmentId,
        },
      });
      const record = extractOcrStatusRecord(res);
      if (record && updateState) {
        applyOcrRecord(record);
      }
      return record;
    },
    [apiClient, applyOcrRecord, ocrAttachmentId],
  );

  // Load / Sync initial OCR status from the separate OCR result collection.
  useEffect(() => {
    if (!ocrAttachmentId) return;
    let cancelled = false;
    setOcrResultId(null);
    setOcrStatus('no-ocr');
    setOcrError(null);

    loadOcrStatus({ updateState: false })
      .then((record) => {
        if (cancelled || !record) return;
        applyOcrRecord(record);
      })
      .catch(console.error);

    return () => {
      cancelled = true;
    };
  }, [ocrAttachmentId, loadOcrStatus, applyOcrRecord]);

  // Polling for OCR job completion when ocrStatus is 'pending-ocr'
  useEffect(() => {
    if (ocrStatus !== 'pending-ocr' || !ocrAttachmentId) return;
    let timer: any = null;
    let cancelled = false;
    let noOcrPollCount = 0;

    const poll = async () => {
      try {
        const record = await loadOcrStatus({ updateState: false });
        if (cancelled) return;
        if (record) {
          const status = record.status || 'no-ocr';
          if (status === 'pending-ocr') {
            applyOcrRecord(record);
            timer = setTimeout(poll, 3000);
            return;
          }

          if (isOcrCompleteStatus(status)) {
            applyOcrRecord(record);
            setActiveTab('ocr');
            message.success(t('OCR processing completed!'));
            return;
          }

          if (status === 'failed') {
            applyOcrRecord(record);
            message.error(record.error || t('OCR processing failed'));
            return;
          }

          if (status === 'no-ocr' && noOcrPollCount < 3) {
            noOcrPollCount += 1;
            timer = setTimeout(poll, 3000);
            return;
          }

          applyOcrRecord(record);
        } else if (noOcrPollCount < 3) {
          noOcrPollCount += 1;
          timer = setTimeout(poll, 3000);
        } else {
          setOcrResultId(null);
          setOcrStatus('no-ocr');
          setOcrError(null);
        }
      } catch (err) {
        console.error('Polling error', err);
        timer = setTimeout(poll, 3000);
      }
    };

    timer = setTimeout(poll, 3000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [applyOcrRecord, ocrStatus, ocrAttachmentId, loadOcrStatus, t]);

  const handleRunOcr = async () => {
    if (!ocrAttachmentId) return;
    try {
      setOcrStatus('pending-ocr');
      const res = await apiClient.request({
        url: 'filePreviewAuth:runOcr',
        method: 'post',
        data: {
          attachmentId: ocrAttachmentId,
        },
      });
      const record = extractOcrStatusRecord(res);
      if (record) {
        applyOcrRecord({ ...record, status: record.status || 'pending-ocr' });
      }
      message.info(t('OCR process started in the background.'));
    } catch (err: any) {
      message.error(err?.message || t('Failed to start OCR process.'));
      setOcrStatus('no-ocr');
    }
  };

  const onDownload = useCallback(
    async (e?: { preventDefault?: () => void; stopPropagation?: () => void }) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      setDownloading(true);
      try {
        await downloadFileWithAuth(file, apiClient);
      } catch {
        message.error(t('Failed to download file'));
      } finally {
        setDownloading(false);
      }
    },
    [file, apiClient, t],
  );

  const onClose = useCallback(() => {
    onSwitchIndex(null);
    setPreviewMode('visual');
    setActiveTab('preview');
  }, [onSwitchIndex]);

  // Determine which inline previewer to use (null for non-previewable)
  const PreviewerComponent = useMemo(() => {
    if (isPdfFile(file)) return AuthPdfInlinePreviewer;
    if (isImageFile(file)) return AuthImageInlinePreviewer;
    if (isTextFile(file)) return AuthTextInlinePreviewer;
    if (isDocxFile(file)) return AuthDocxInlinePreviewer;
    if (isXlsxFile(file)) return AuthXlsxInlinePreviewer;
    if (isPptxFile(file)) return AuthPptxInlinePreviewer;
    return null;
  }, [file]);

  const canPreview = PreviewerComponent != null || previewMode === 'raw';

  const tabItems = [
    {
      key: 'preview',
      label: (
        <span>
          <EyeOutlined /> {t('Visual Preview')}
        </span>
      ),
      children: (
        <div
          style={{
            height: '70vh',
            width: '100%',
            overflow: 'auto',
            background: '#f5f5f5',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          {PreviewerComponent ? <PreviewerComponent file={file} /> : null}
        </div>
      ),
    },
    {
      key: 'ocr',
      label: (
        <span>
          <ScanOutlined /> {t('OCR & Verify')}
        </span>
      ),
      children: (
        <div style={{ height: '70vh', width: '100%', display: 'flex', flexDirection: 'column' }}>
          {ocrStatus === 'no-ocr' && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                height: '100%',
                padding: '40px',
                background: '#fafafa',
                borderRadius: '8px',
              }}
            >
              <ScanOutlined style={{ fontSize: '64px', color: '#1890ff', marginBottom: '20px' }} />
              <h3 style={{ fontSize: '18px', fontWeight: 600, marginBottom: '10px' }}>
                {t('Word-level Bilingual (English & Vietnamese) OCR')}
              </h3>
              <p style={{ color: '#8c8c8c', maxWidth: '480px', textAlign: 'center', marginBottom: '24px' }}>
                {t(
                  'No word-level OCR data is available for this file yet. Run Tesseract OCR to start coordinate verification.',
                )}
              </p>
              <Button type="primary" size="large" icon={<ThunderboltOutlined />} onClick={handleRunOcr}>
                {t('Run Tesseract OCR')}
              </Button>
            </div>
          )}
          {ocrStatus === 'pending-ocr' && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                height: '100%',
                padding: '40px',
              }}
            >
              <Spin size="large" tip={t('Analyzing layout structure and running bilingual OCR...')} />
              <p style={{ color: '#8c8c8c', marginTop: '20px', fontSize: '13px', textAlign: 'center' }}>
                {t(
                  'Extracting word-level coordinates via Tesseract-OCR. This will automatically refresh when complete.',
                )}
              </p>
            </div>
          )}
          {ocrStatus === 'failed' && (
            <div style={{ padding: '40px' }}>
              <Alert
                type="error"
                showIcon
                message={t('OCR processing failed')}
                description={ocrError || t('Please try running OCR again.')}
                style={{ marginBottom: 24 }}
              />
              <Button type="primary" icon={<ThunderboltOutlined />} onClick={handleRunOcr}>
                {t('Run Tesseract OCR')}
              </Button>
            </div>
          )}
          {isOcrCompleteStatus(ocrStatus) && (
            <div style={{ flex: 1, height: '100%', overflow: 'hidden' }}>
              {OcrVerifyBlock && ocrResultId ? (
                <OcrVerifyBlock
                  collection="attachmentOcrResults"
                  recordId={ocrResultId}
                  pdfField="attachment"
                  jsonField="data"
                  statusField="status"
                />
              ) : OcrVerifyBlock ? (
                <div style={{ padding: '20px' }}>
                  <Alert
                    type="error"
                    message={t('OCR result record not found')}
                    description={t('Please try running OCR again.')}
                    showIcon
                  />
                </div>
              ) : (
                <div style={{ padding: '20px' }}>
                  <Alert
                    type="error"
                    message={t('Plugin OCR Verify Block is not enabled')}
                    description={t(
                      'Please enable the plugin-ocr-verify-block plugin to display the verify splitter layout.',
                    )}
                    showIcon
                  />
                </div>
              )}
            </div>
          )}
        </div>
      ),
    },
  ];

  return (
    <Modal
      open={index != null}
      className={PREVIEW_MODAL_CLASS}
      wrapClassName={PREVIEW_MODAL_WRAP_CLASS}
      style={PREVIEW_MODAL_STYLE}
      title={
        <PreviewModalTitle
          file={file}
          title={file ? getFileDisplayName(file) : 'File'}
          ocrStatus={ocrStatus}
          isOcrSupported={isOcrSupported}
        />
      }
      onCancel={onClose}
      footer={
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%',
          }}
        >
          <div key="left-actions">
            {!isOcrSupported && (
              <Button onClick={() => setPreviewMode((prev) => (prev === 'visual' ? 'raw' : 'visual'))}>
                {previewMode === 'visual' ? t('View Raw Parsed Text') : t('View Visual Preview')}
              </Button>
            )}
          </div>
          <Space wrap>
            <Button key="download" onClick={onDownload} loading={downloading}>
              {t('Download')}
            </Button>
            <Button key="close" onClick={onClose}>
              {t('Close')}
            </Button>
          </Space>
        </div>
      }
      width={getPreviewModalWidth(canPreview, 520)}
      centered={true}
    >
      {isOcrSupported ? (
        <Tabs
          activeKey={activeTab}
          onChange={(key: string) => setActiveTab(key as 'preview' | 'ocr')}
          items={tabItems}
          style={{ width: '100%', height: '100%' }}
        />
      ) : (
        <div
          style={{
            maxWidth: '100%',
            minWidth: 0,
            maxHeight: canPreview ? 'calc(100vh - 256px)' : 'auto',
            height: canPreview ? '70vh' : 'auto',
            width: '100%',
            background: 'white',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            overflow: 'auto',
          }}
        >
          {previewMode === 'raw' ? (
            <AuthRawTextPreviewer file={file} />
          ) : PreviewerComponent ? (
            <PreviewerComponent file={file} />
          ) : (
            <Alert
              type="info"
              style={{ width: '100%' }}
              description={t('This file type cannot be previewed. Click Download to save the file.')}
              showIcon
            />
          )}
        </div>
      )}
    </Modal>
  );
}

// ─── Download-only previewer (for filePreviewTypes non-previewable) ──

function AuthDownloadPreviewer({ file }: any) {
  const apiClient = useAPIClient();
  const t = useT();

  const authDownload = useCallback(async () => {
    try {
      await downloadFileWithAuth(file, apiClient);
    } catch {
      message.error(t('Failed to download file'));
    }
  }, [file, apiClient, t]);

  return (
    <Alert
      type="info"
      style={{ width: '100%' }}
      description={
        <span>
          {t('This file type cannot be previewed. ')}{' '}
          <a onClick={authDownload} style={{ textDecoration: 'underline', cursor: 'pointer' }}>
            {t('Download')}
          </a>
        </span>
      }
      showIcon
    />
  );
}

type FilePreviewRegistryLike = {
  add: (descriptor: {
    match: (file: unknown) => boolean;
    Previewer: React.ComponentType<any>;
    getThumbnailURL?: (file: unknown) => string | null;
  }) => void;
};

// ─── Plugin class ───────────────────────────────────────────────────

export class PluginFilePreviewAuthClient extends Plugin {
  private documentPreviewController?: DocumentPreviewController;

  private getDocumentPreviewController(): DocumentPreviewController {
    if (!this.documentPreviewController) {
      this.documentPreviewController = new DocumentPreviewController(this.app);
    }
    return this.documentPreviewController;
  }

  openDocumentPreview(source: DocumentPreviewSource): DocumentPreviewHandle {
    return this.getDocumentPreviewController().openDocumentPreview(source);
  }

  async load() {
    this.getDocumentPreviewController();
    registerFilePreviewAIWorkContext(this.app);

    // ────────────────────────────────────────────────────────────────
    // 1) attachmentFileTypes: Catch-ALL handler for Upload/Attachment
    //    This intercepts ALL file clicks (any type) and provides:
    //    - Authenticated preview for PDF/image/text
    //    - Authenticated download for ALL files (including non-previewable)
    // ────────────────────────────────────────────────────────────────
    attachmentFileTypes.add({
      match() {
        return true; // Match ALL files
      },
      Previewer: AuthCatchAllModalPreviewer,
    });

    // ────────────────────────────────────────────────────────────────
    // 2) filePreviewTypes: Handlers for File Manager & cross-plugin previews.
    //    In client v1, @nocobase/plugin-file-manager and @nocobase/plugin-file-manager/client-v2
    //    load as separate AMD bundles with distinct filePreviewTypes registries; register into both
    //    so blocks (DisplayPreviewFieldModel/UploadFieldModel), Carbone, and External Storage share them.
    // ────────────────────────────────────────────────────────────────
    const registries = Array.from(
      new Set<FilePreviewRegistryLike>([filePreviewTypes, filePreviewTypesV2].filter(Boolean)),
    );

    const descriptors: Parameters<FilePreviewRegistryLike['add']>[0][] = [
      {
        match() {
          return true; // Fallback for all files
        },
        Previewer: wrapWithAuthModalPreviewer(AuthDownloadPreviewer),
      },
      {
        match: isPdfFile,
        Previewer: wrapWithAuthModalPreviewer(AuthPdfInlinePreviewer),
      },
      {
        match: isImageFile,
        getThumbnailURL: (file: unknown) =>
          getSafeImageThumbnailUrl(file, this.app?.apiClient?.axios?.defaults?.baseURL),
        Previewer: wrapWithAuthModalPreviewer(AuthImageInlinePreviewer),
      },
      {
        match: isTextFile,
        Previewer: wrapWithAuthModalPreviewer(AuthTextInlinePreviewer),
      },
      {
        match: isDocxFile,
        Previewer: wrapWithAuthModalPreviewer(AuthDocxInlinePreviewer),
      },
      {
        match: isXlsxFile,
        Previewer: wrapWithAuthModalPreviewer(AuthXlsxInlinePreviewer),
      },
      {
        match: isPptxFile,
        Previewer: wrapWithAuthModalPreviewer(AuthPptxInlinePreviewer),
      },
    ];

    for (const registry of registries) {
      for (const descriptor of descriptors) {
        registry.add(descriptor);
      }
    }
  }
}

export default PluginFilePreviewAuthClient;
