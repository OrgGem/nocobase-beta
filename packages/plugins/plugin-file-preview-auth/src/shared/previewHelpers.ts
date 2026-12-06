// SPDX-License-Identifier: Apache-2.0

const MAX_CACHED_BLOBS = 20;

const INTERNAL_AUTHENTICATED_DOWNLOAD_ACTIONS = [
  '/filePreviewAuth:download',
  '/extStorage:download',
  '/skillHub:download',
  '/worker-monitor',
  '/carboneTemplates:download',
  '/attachments:stream',
  '/attachments:sftpStream',
];

function getWindowPublicPath(): string {
  if (typeof window === 'undefined') {
    return '/';
  }
  const win = window as unknown as Record<string, unknown>;
  const raw = win.__nocobase_dev_public_path__ ?? win.__nocobase_public_path__;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : '/';
}

function resolveApiPathPrefixes(apiBaseUrl?: string): string[] {
  const prefixes = new Set<string>(['/api']);
  const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://local';

  if (typeof apiBaseUrl === 'string' && apiBaseUrl.trim()) {
    try {
      const parsedBase = new URL(apiBaseUrl.trim(), baseOrigin);
      const normalized = parsedBase.pathname.replace(/\/+$/, '');
      if (normalized) {
        prefixes.add(normalized.startsWith('/') ? normalized : `/${normalized}`);
      }
    } catch {
      // Ignore malformed baseURL values and keep default /api prefix.
    }
  }

  const publicPath = getWindowPublicPath().replace(/\/+$/, '');
  if (publicPath && publicPath !== '/') {
    const normalizedPublic = publicPath.startsWith('/') ? publicPath : `/${publicPath}`;
    prefixes.add(`${normalizedPublic}/api`);
  }

  return Array.from(prefixes);
}

export function isInternalAuthenticatedDownloadUrl(url: string, apiBaseUrl?: string): boolean {
  if (!url) return false;
  try {
    const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://local';
    const parsed = new URL(url, baseOrigin);
    if (parsed.origin !== baseOrigin) {
      return false;
    }
    const apiPrefixes = resolveApiPathPrefixes(apiBaseUrl);
    return apiPrefixes.some((prefix) =>
      INTERNAL_AUTHENTICATED_DOWNLOAD_ACTIONS.some((actionPath) => {
        const pathname = `${prefix}${actionPath}`;
        return (
          parsed.pathname === pathname ||
          parsed.pathname.startsWith(`${pathname}/`) ||
          parsed.pathname.startsWith(`${pathname}:`)
        );
      }),
    );
  } catch {
    return false;
  }
}

export interface ExtStorageUrlTarget {
  directoryId: string;
  path: string;
}

export interface PermanentFileUrlTarget {
  appName: string;
  dataSourceKey: string;
  collectionName: string;
  id: string;
  extname?: string;
  preview: boolean;
  download: boolean;
}

export interface AttachmentStreamUrlTarget {
  id: string;
  collectionName?: string;
  mode?: string;
}

const PERMANENT_FILE_IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

function decodeUrlIfEncoded(raw: string): string {
  try {
    return raw.includes('%2F') || raw.includes('%2f') || raw.includes('%3F') || raw.includes('%3f')
      ? decodeURIComponent(raw)
      : raw;
  } catch {
    return raw;
  }
}

export function parsePermanentFileUrl(url: unknown): PermanentFileUrlTarget | null {
  if (typeof url !== 'string' || !url.trim()) {
    return null;
  }
  try {
    const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://local';
    const parsed = new URL(decodeUrlIfEncoded(url.trim()), baseOrigin);
    if (typeof location !== 'undefined' && /^[a-z][a-z\d+.-]*:/i.test(url.trim()) && parsed.origin !== baseOrigin) {
      const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : undefined;
      const rawApiBase = typeof win?.__nocobase_api_base_url__ === 'string' ? win.__nocobase_api_base_url__ : '';
      let trustedApiOrigin = '';
      if (rawApiBase) {
        try {
          trustedApiOrigin = new URL(rawApiBase, baseOrigin).origin;
        } catch {
          trustedApiOrigin = '';
        }
      }
      if (!trustedApiOrigin || parsed.origin !== trustedApiOrigin) {
        return null;
      }
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    const filesIdx = segments.lastIndexOf('files');
    if (filesIdx >= 0 && segments.length - filesIdx === 5) {
      const appName = decodeURIComponent(segments[filesIdx + 1]);
      const dataSourceKey = decodeURIComponent(segments[filesIdx + 2]);
      const collectionName = decodeURIComponent(segments[filesIdx + 3]);
      const fileSegment = decodeURIComponent(segments[filesIdx + 4]);
      if (
        !PERMANENT_FILE_IDENTIFIER_PATTERN.test(appName) ||
        !PERMANENT_FILE_IDENTIFIER_PATTERN.test(dataSourceKey) ||
        !PERMANENT_FILE_IDENTIFIER_PATTERN.test(collectionName) ||
        !fileSegment
      ) {
        return null;
      }
      const dotIdx = fileSegment.lastIndexOf('.');
      const extname = dotIdx > 0 ? fileSegment.slice(dotIdx + 1).toLowerCase() : undefined;
      const id = dotIdx > 0 ? fileSegment.slice(0, dotIdx) : fileSegment;
      if (!id) {
        return null;
      }
      return {
        appName,
        dataSourceKey,
        collectionName,
        id,
        extname: extname || undefined,
        preview: parsed.searchParams.get('preview') === '1',
        download: parsed.searchParams.get('download') === '1',
      };
    }

    const getFileMatch = parsed.pathname.match(/\/([^/]+):getFile\/([^/]+)$/);
    if (getFileMatch) {
      const collectionName = decodeURIComponent(getFileMatch[1]);
      const id = decodeURIComponent(getFileMatch[2]);
      if (PERMANENT_FILE_IDENTIFIER_PATTERN.test(collectionName) && id) {
        return {
          appName: parsed.searchParams.get('__appName') || 'main',
          dataSourceKey: 'main',
          collectionName,
          id,
          preview: parsed.searchParams.get('preview') === '1',
          download: parsed.searchParams.get('download') === '1',
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

export function parseAttachmentStreamUrl(url: unknown, apiBaseUrl?: string): AttachmentStreamUrlTarget | null {
  if (typeof url !== 'string' || !url.trim()) {
    return null;
  }
  try {
    const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://local';
    const parsed = new URL(decodeUrlIfEncoded(url.trim()), baseOrigin);
    const apiPrefixes = resolveApiPathPrefixes(apiBaseUrl);
    const isStreamEndpoint =
      apiPrefixes.some((prefix) => parsed.pathname === `${prefix}/attachments:stream`) ||
      /(?:^|\/)api\/attachments:stream$/.test(parsed.pathname);
    if (!isStreamEndpoint) {
      return null;
    }
    const id = (parsed.searchParams.get('filterByTk') || '').trim();
    if (!id) {
      return null;
    }
    const collectionName = (parsed.searchParams.get('collection') || '').trim() || undefined;
    const mode = (parsed.searchParams.get('mode') || '').trim() || undefined;
    return { id, collectionName, mode };
  } catch {
    return null;
  }
}

export function parseExtStorageDownloadUrl(url: unknown, apiBaseUrl?: string): ExtStorageUrlTarget | null {
  if (typeof url !== 'string' || !url.trim()) {
    return null;
  }
  try {
    const baseOrigin = typeof location !== 'undefined' ? location.origin : 'http://local';
    const parsed = new URL(url, baseOrigin);
    if (parsed.origin !== baseOrigin) {
      return null;
    }
    const apiPrefixes = resolveApiPathPrefixes(apiBaseUrl);
    const isExtStorageDownload =
      apiPrefixes.some((prefix) => parsed.pathname === `${prefix}/extStorage:download`) ||
      /(?:^|\/)api\/extStorage:download$/.test(parsed.pathname);
    if (!isExtStorageDownload) {
      return null;
    }
    const directoryId = (parsed.searchParams.get('directoryId') || parsed.searchParams.get('filterByTk') || '').trim();
    const filePath = (parsed.searchParams.get('path') || '').trim();
    if (!directoryId || !filePath) {
      return null;
    }
    return { directoryId, path: filePath };
  } catch {
    return null;
  }
}

export function combineTitleAndExt(title: unknown, extname: unknown): string {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanExt = typeof extname === 'string' ? extname.trim() : '';
  if (!cleanTitle) {
    return '';
  }
  if (!cleanExt) {
    return cleanTitle;
  }
  const normalizedExt = cleanExt.startsWith('.') ? cleanExt : `.${cleanExt}`;
  if (cleanTitle.toLowerCase().endsWith(normalizedExt.toLowerCase())) {
    return cleanTitle;
  }
  return `${cleanTitle}${normalizedExt}`;
}

export function normalizeMimeTypeValue(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const bare = value.split(';', 1)[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(bare) ? bare : '';
}

export const FILE_PREVIEW_WORK_CONTEXT_TYPE = 'file-preview';

export interface FilePreviewWorkContextPayload {
  type: typeof FILE_PREVIEW_WORK_CONTEXT_TYPE;
  uid: string;
  title: string;
  content: {
    source: 'plugin-file-preview-auth';
    file: Record<string, unknown>;
  };
}

export function buildFilePreviewWorkContext(file: unknown, apiBaseUrl?: string): FilePreviewWorkContextPayload {
  const source = file && typeof file === 'object' ? (file as Record<string, unknown>) : {};
  const storage =
    source.storage && typeof source.storage === 'object' ? (source.storage as Record<string, unknown>) : {};
  const candidateUrl = source.url ?? source.downloadUrl ?? source.preview;
  const extStorageTarget = parseExtStorageDownloadUrl(candidateUrl, apiBaseUrl);
  const permanentTarget = parsePermanentFileUrl(candidateUrl);
  const streamTarget = parseAttachmentStreamUrl(candidateUrl, apiBaseUrl);
  const combinedTitle = source.title && source.extname ? combineTitleAndExt(source.title, source.extname) : '';
  const title = String(combinedTitle || source.filename || source.name || source.title || 'file');
  const fields = [
    'id',
    'uid',
    'url',
    'preview',
    'title',
    'extname',
    'mimetype',
    'size',
    'path',
    'directoryId',
    'storage_id',
    'storage',
    'collectionName',
  ];
  const directoryId = source.directoryId ?? extStorageTarget?.directoryId;
  const resolvedPath = source.path ?? extStorageTarget?.path;
  const resolvedId = source.id ?? permanentTarget?.id ?? streamTarget?.id;
  const resolvedCollection =
    source.collectionName ?? source.collection ?? permanentTarget?.collectionName ?? streamTarget?.collectionName;
  const normalized: Record<string, unknown> = {
    ...Object.fromEntries(fields.map((key) => [key, source[key]])),
    ...(resolvedId !== undefined ? { id: resolvedId } : {}),
    ...(resolvedCollection !== undefined ? { collectionName: resolvedCollection } : {}),
    ...(directoryId !== undefined ? { directoryId } : {}),
    ...(resolvedPath !== undefined ? { path: resolvedPath } : {}),
    filename: source.filename || source.name,
    name: source.name || source.filename,
    storageId: source.storageId ?? source.storage_id ?? storage.id,
    storageType: source.storageType || storage.type,
    storageName: source.storageName || storage.name,
  };
  return {
    type: FILE_PREVIEW_WORK_CONTEXT_TYPE,
    uid: `file-preview:${String(resolvedId ?? source.uid ?? source.url ?? resolvedPath ?? title)}`,
    title,
    content: { source: 'plugin-file-preview-auth', file: normalized },
  };
}

export function toPdfBlob(blob: Blob): Blob {
  if (blob.type === 'application/pdf') {
    return blob;
  }
  return new Blob([blob], { type: 'application/pdf' });
}

export interface LruBlobCache {
  getOrLoad(token: string, key: string, loader: () => Promise<Blob>): Promise<Blob>;
  clear(): void;
  size(): number;
}

export function createLruBlobCache(maxEntries = MAX_CACHED_BLOBS): LruBlobCache {
  const entries = new Map<string, Promise<Blob>>();
  let activeToken: string | null = null;

  return {
    getOrLoad(token: string, key: string, loader: () => Promise<Blob>): Promise<Blob> {
      if (activeToken !== null && activeToken !== token) {
        entries.clear();
      }
      activeToken = token;

      const existing = entries.get(key);
      if (existing) {
        entries.delete(key);
        entries.set(key, existing);
        return existing;
      }

      const pending = loader().catch((err) => {
        if (entries.get(key) === pending) {
          entries.delete(key);
        }
        throw err;
      });

      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
      entries.set(key, pending);
      return pending;
    },
    clear() {
      entries.clear();
      activeToken = null;
    },
    size() {
      return entries.size;
    },
  };
}

export interface ParsedWorkbookSheets {
  sheetNames: string[];
  sheetsRows: Record<string, string[][]>;
}

interface SheetJsWorkbookLike {
  SheetNames: string[];
  Sheets: Record<string, unknown>;
}

interface SheetJsUtilsLike {
  sheet_to_json: <T = unknown>(sheet: unknown, options: { header: number; defval: string }) => T[];
}

export function parseXlsxSheetsToRows(workbook: SheetJsWorkbookLike, utils: SheetJsUtilsLike): ParsedWorkbookSheets {
  const sheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
  const sheetsRows: Record<string, string[][]> = {};

  for (const name of sheetNames) {
    const sheet = workbook.Sheets[name];
    const rawRows = utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    const rows = rawRows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []));
    while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
      rows.pop();
    }
    sheetsRows[name] = rows;
  }

  return { sheetNames, sheetsRows };
}

export const PREVIEW_MODAL_WRAP_CLASS = 'nb-auth-file-preview-modal-wrap';
export const PREVIEW_MODAL_CLASS = 'nb-auth-file-preview-modal';
export const PREVIEW_MODAL_COMPACT_WIDTH = 560;
export const PREVIEW_MODAL_EXPANDED_WIDTH = '90%';

const PREVIEW_MODAL_STYLE_ATTR = 'data-nb-auth-file-preview-modal-style';

export const PREVIEW_MODAL_STYLE = {
  top: 0,
  margin: 'auto',
  paddingBottom: 0,
  maxWidth: 'calc(100% - 32px)',
  minWidth: 0,
} as const;

export function getPreviewModalWidth(canPreview: boolean, compactWidth = PREVIEW_MODAL_COMPACT_WIDTH): string | number {
  return canPreview ? PREVIEW_MODAL_EXPANDED_WIDTH : compactWidth;
}

// Replace Ant Design's inline-block + 100%-tall ::before centering and 100vw max-width with container-relative flex centering so right-side AI chat panels shrinking body never wrap the modal 100vh downward.
export function ensurePreviewModalStyles(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc?.head || doc.head.querySelector(`style[${PREVIEW_MODAL_STYLE_ATTR}="true"]`)) {
    return;
  }
  const styleEl = doc.createElement('style');
  styleEl.setAttribute(PREVIEW_MODAL_STYLE_ATTR, 'true');
  styleEl.textContent = `
    .${PREVIEW_MODAL_WRAP_CLASS} {
      display: flex;
      align-items: safe center;
      justify-content: center;
      padding-block: 16px;
      box-sizing: border-box;
      overscroll-behavior: contain;
    }
    .${PREVIEW_MODAL_WRAP_CLASS}::before {
      display: none !important;
      content: none !important;
    }
    .${PREVIEW_MODAL_WRAP_CLASS} > .${PREVIEW_MODAL_CLASS} {
      top: 0;
      margin: auto;
      padding-bottom: 0;
      max-width: calc(100% - 32px);
      min-width: 0;
      text-align: start;
    }
    .${PREVIEW_MODAL_WRAP_CLASS} > .${PREVIEW_MODAL_CLASS} [class*="-modal-content"] {
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: clip;
    }
    .docx-preview-wrapper-wrapper {
      align-items: safe center;
      padding: 16px;
      box-sizing: border-box;
    }
  `;
  doc.head.appendChild(styleEl);
}
