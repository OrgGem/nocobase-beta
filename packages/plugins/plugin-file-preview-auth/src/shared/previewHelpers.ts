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
  const extStorageTarget = parseExtStorageDownloadUrl(source.url ?? source.downloadUrl ?? source.preview, apiBaseUrl);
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
  const normalized: Record<string, unknown> = {
    ...Object.fromEntries(fields.map((key) => [key, source[key]])),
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
    uid: `file-preview:${String(source.id ?? source.uid ?? source.url ?? resolvedPath ?? title)}`,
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
    .${PREVIEW_MODAL_WRAP_CLASS} .docx-preview-wrapper-wrapper {
      align-items: safe center;
      padding: 16px;
      box-sizing: border-box;
    }
  `;
  doc.head.appendChild(styleEl);
}
