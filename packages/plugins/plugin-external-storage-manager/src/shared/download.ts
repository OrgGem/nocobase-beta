// SPDX-License-Identifier: Apache-2.0

export interface ExtStorageApiClientLike {
  appName?: string;
  auth?: {
    token?: string | null;
    role?: string | null;
    locale?: string | null;
    authenticator?: string | null;
  };
  axios?: {
    defaults?: {
      baseURL?: string;
    };
  };
  getHeaders?: () => Record<string, string | undefined>;
}

export function resolveExtStorageActionUrl(api: ExtStorageApiClientLike | undefined, actionPath: string): string {
  const rawBase = api?.axios?.defaults?.baseURL;
  const base = typeof rawBase === 'string' && rawBase.trim() ? rawBase.trim().replace(/\/+$/, '') : '/api';
  const cleanAction = actionPath.replace(/^\/+/, '');
  return `${base}/${cleanAction}`;
}

export function buildExtStorageAuthHeaders(api: ExtStorageApiClientLike | undefined): Headers {
  const headers = new Headers();
  const rawHeaders = api?.getHeaders?.() || {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof value === 'string' && value.trim()) {
      headers.set(key, value);
    }
  }
  const token = typeof api?.auth?.token === 'string' ? api.auth.token.trim() : '';
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (api?.auth?.role && !headers.has('X-Role')) {
    headers.set('X-Role', api.auth.role);
  }
  if (api?.auth?.locale && !headers.has('X-Locale')) {
    headers.set('X-Locale', api.auth.locale);
  }
  if (api?.auth?.authenticator && !headers.has('X-Authenticator')) {
    headers.set('X-Authenticator', api.auth.authenticator);
  }
  if (api?.appName && !headers.has('X-App')) {
    headers.set('X-App', api.appName);
  }
  return headers;
}

function parseDispositionFilename(headerValue: string | null | undefined): string {
  if (!headerValue) {
    return '';
  }
  const utf8Match = headerValue.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    const raw = utf8Match[1].trim().replace(/^"(.*)"$/, '$1');
    try {
      const decoded = decodeURIComponent(raw)
        .replace(/[\r\n\0]/g, '')
        .replace(/^.*[/\\]/, '')
        .trim();
      if (decoded) return decoded;
    } catch {
      // Fall through to plain filename parameter.
    }
  }
  const quotedMatch = headerValue.match(/filename\s*=\s*"([^"]+)"/i);
  if (quotedMatch?.[1]) {
    const cleaned = quotedMatch[1]
      .replace(/[\r\n\0]/g, '')
      .replace(/^.*[/\\]/, '')
      .trim();
    if (cleaned) return cleaned;
  }
  return '';
}

export async function downloadExtStorageFile(
  api: ExtStorageApiClientLike | undefined,
  directoryId: number | string,
  filePath: string,
): Promise<void> {
  const params = new URLSearchParams({
    directoryId: String(directoryId),
    path: filePath,
    mode: 'attachment',
  });
  const url = resolveExtStorageActionUrl(api, `extStorage:download?${params.toString()}`);
  const headers = buildExtStorageAuthHeaders(api);

  const response = await fetch(url, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }

  const blob = await response.blob();
  const fallbackName = filePath.replace(/\\/g, '/').split('/').pop()?.trim() || 'download';
  const filename = parseDispositionFilename(response.headers?.get?.('content-disposition')) || fallbackName;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
