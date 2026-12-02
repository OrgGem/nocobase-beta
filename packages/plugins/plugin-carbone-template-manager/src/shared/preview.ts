// SPDX-License-Identifier: Apache-2.0

export interface CarbonePreviewFile {
  url: string;
  filename: string;
  name: string;
  title: string;
  extname: string;
  mimetype: string;
  blob?: Blob;
  originFileObj?: Blob;
}

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.html': 'text/html',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.rtf': 'application/rtf',
  '.epub': 'application/epub+zip',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

export function mimeTypeFromExt(extname: string): string {
  if (!extname) return 'application/octet-stream';
  const normalized = extname.startsWith('.') ? extname.toLowerCase() : `.${extname.toLowerCase()}`;
  return MIME_BY_EXT[normalized] || 'application/octet-stream';
}

export function buildCarbonePreviewFile(params: {
  url: string;
  filename: string;
  format?: string;
  blob?: Blob;
}): CarbonePreviewFile {
  const { url, filename, format, blob } = params;
  const dotIndex = filename ? filename.lastIndexOf('.') : -1;
  const derivedExt = dotIndex > 0 ? filename.slice(dotIndex).toLowerCase() : '';
  const extname = derivedExt || (format ? `.${format.replace(/^\./, '').toLowerCase()}` : '');
  const title = dotIndex > 0 ? filename.slice(0, dotIndex) : filename;
  const mimetype = mimeTypeFromExt(extname);
  const typedBlob =
    blob && (!blob.type || blob.type === 'application/octet-stream') && mimetype !== 'application/octet-stream'
      ? new Blob([blob], { type: mimetype })
      : blob;

  return {
    url,
    filename,
    name: filename,
    title,
    extname,
    mimetype,
    ...(typedBlob ? { blob: typedBlob, originFileObj: typedBlob } : {}),
  };
}

export function triggerBlobDownload(blobUrl: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename || 'download';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}
