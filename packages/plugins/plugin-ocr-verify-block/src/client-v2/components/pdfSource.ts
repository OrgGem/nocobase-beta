/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type PreviewMediaKind = 'pdf' | 'image';

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|tiff?)$/i;

export function getPdfSource(url: string, origin: string, headers: Record<string, string>) {
  const resolved = new URL(url, origin);
  const local = resolved.origin === origin;
  return { url: resolved.href, httpHeaders: local ? headers : undefined, withCredentials: local };
}

export function resolvePreviewAuthUrl(options: {
  url?: string;
  attachmentId?: string | number | null;
  collection?: string;
  baseURL?: string;
}): string {
  const rawUrl = options.url?.trim() || '';
  if (
    rawUrl &&
    (/^(blob|data):/i.test(rawUrl) ||
      rawUrl.includes('filePreviewAuth:download') ||
      rawUrl.includes('filePreviewAuth:streamDocument'))
  ) {
    return rawUrl;
  }

  const rawId = options.attachmentId == null ? '' : String(options.attachmentId).trim();
  if (rawId && (!rawUrl || !/^https?:\/\//i.test(rawUrl))) {
    const apiBase =
      typeof options.baseURL === 'string' && options.baseURL.trim()
        ? options.baseURL.trim().replace(/\/+$/, '')
        : '/api';
    const params = new URLSearchParams({
      id: rawId,
      collection: options.collection || 'attachments',
      mode: 'inline',
    });
    return `${apiBase}/filePreviewAuth:download?${params.toString()}`;
  }

  return rawUrl;
}

function hasPdfSignature(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 64);
  for (let i = 0; i <= limit - 5; i += 1) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

function hasImageSignature(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return true;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return true;
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return true;
  }
  return false;
}

function isHtmlPayload(contentType: string, bytes: Uint8Array): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime === 'text/html' || mime === 'application/xhtml+xml') {
    return true;
  }
  const sample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 128)).trimStart().toLowerCase();
  return sample.startsWith('<!doctype html') || sample.startsWith('<html');
}

export function detectPreviewKind(options: {
  mimetype?: string;
  filename?: string;
  url?: string;
  headerBytes?: Uint8Array;
}): PreviewMediaKind {
  if (options.headerBytes?.length) {
    if (hasPdfSignature(options.headerBytes)) return 'pdf';
    if (hasImageSignature(options.headerBytes)) return 'image';
  }

  const normalizedMime = (options.mimetype || '').split(';')[0].trim().toLowerCase();
  if (normalizedMime.startsWith('image/')) return 'image';
  if (normalizedMime === 'application/pdf') return 'pdf';

  const cleanFilename = (options.filename || '').split('?')[0].split('#')[0];
  if (IMAGE_EXT_RE.test(cleanFilename)) return 'image';

  const cleanUrl = (options.url || '').split('?')[0].split('#')[0];
  if (IMAGE_EXT_RE.test(cleanUrl)) return 'image';

  return 'pdf';
}

export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file bytes'));
    reader.readAsArrayBuffer(blob);
  });
}

export async function fetchAuthenticatedPreview(options: {
  url: string;
  origin: string;
  headers: Record<string, string>;
  mimetype?: string;
  filename?: string;
  signal?: AbortSignal;
}): Promise<{ kind: PreviewMediaKind; bytes: Uint8Array; blob: Blob; mimeType: string }> {
  const isInlineScheme = /^(blob|data):/i.test(options.url);
  const source = isInlineScheme
    ? { url: options.url, httpHeaders: undefined, withCredentials: false }
    : getPdfSource(options.url, options.origin, options.headers);

  const response = await fetch(source.url, {
    method: 'GET',
    headers: source.httpHeaders,
    credentials: source.withCredentials ? 'include' : 'omit',
    signal: options.signal,
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const headerMime = response.headers?.get?.('content-type') || '';
  const blob = await response.blob();
  const bytes = await readBlobBytes(blob);
  const headerSlice = bytes.subarray(0, 128);

  if (isHtmlPayload(headerMime || blob.type || '', headerSlice)) {
    throw new Error('Unexpected HTML response while loading preview');
  }

  const effectiveMime = (headerMime || blob.type || options.mimetype || '').split(';')[0].trim().toLowerCase();
  const kind = detectPreviewKind({
    mimetype: effectiveMime || options.mimetype,
    filename: options.filename,
    url: options.url,
    headerBytes: headerSlice,
  });

  const normalizedBlob =
    effectiveMime && blob.type !== effectiveMime ? new Blob([blob], { type: effectiveMime }) : blob;

  return {
    kind,
    bytes,
    blob: normalizedBlob,
    mimeType: effectiveMime,
  };
}
