// SPDX-License-Identifier: Apache-2.0

const SCRIPT_ACTIVE_EXTENSIONS = new Set(['.htm', '.html', '.svg', '.svgz', '.xht', '.xhtml', '.xml', '.xsl', '.xslt']);

const SCRIPT_ACTIVE_MIME_TYPES = new Set([
  'application/xhtml+xml',
  'application/xml',
  'application/xslt+xml',
  'image/svg+xml',
  'text/html',
  'text/xml',
]);

export function isActiveContentStream(filename: string, contentType?: string): boolean {
  const normalizedMime = (contentType || '').split(';', 1)[0].trim().toLowerCase();
  if (normalizedMime && SCRIPT_ACTIVE_MIME_TYPES.has(normalizedMime)) {
    return true;
  }
  const cleanName = (filename || '').split('?')[0].split('#')[0].trim().toLowerCase();
  const dotIndex = cleanName.lastIndexOf('.');
  if (dotIndex < 0) {
    return false;
  }
  return SCRIPT_ACTIVE_EXTENSIONS.has(cleanName.slice(dotIndex));
}

export function resolveSafeStreamDispositionMode(
  mode: unknown,
  filename: string,
  contentType?: string,
): 'inline' | 'attachment' {
  if (mode !== 'inline') {
    return 'attachment';
  }
  return isActiveContentStream(filename, contentType) ? 'attachment' : 'inline';
}

export function buildContentDisposition(filename: string, mode: 'inline' | 'attachment'): string {
  const dispositionType = mode === 'attachment' ? 'attachment' : 'inline';

  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'file';
  const encodedFilename = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`;
}
